package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	_ "modernc.org/sqlite"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/store/sqlstore"
	waLog "go.mau.fi/whatsmeow/util/log"
)

type instanceRow struct {
	ID         string
	Token      string
	Name       string
	WebhookURL string
	Status     string
	QRCode     string
	QRAt       int64
	DeviceJID  string
	Phone      string
	PushName   string
}

type runtimeInstance struct {
	row    *instanceRow
	client *whatsmeow.Client
	qrSeq  int
	mu     sync.Mutex
}

type server struct {
	db           *sql.DB
	container    *sqlstore.Container
	log          waLog.Logger
	mu           sync.RWMutex
	runtime      map[string]*runtimeInstance
	adminKey     string
	httpClient   *http.Client
	mediaRoot    string
	queueMu      sync.Mutex
	queueStarted bool
	queueCancel  context.CancelFunc
	webhookWake  chan struct{}
	webhookDone  chan struct{}
}

func main() {
	dataDir := getenv("DATA_DIR", "/app/data")
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		log.Fatalf("data dir: %v", err)
	}
	if os.Getenv("TMPDIR") == "" {
		tmpDir := filepath.Join(dataDir, "tmp")
		if err := os.MkdirAll(tmpDir, 0o700); err != nil {
			log.Fatalf("tmp dir: %v", err)
		}
		// Large uploads are encrypted through temporary files. Keep them on the data volume, not in container memory.
		_ = os.Setenv("TMPDIR", tmpDir)
	}
	dbPath := getenv("WHATSAPP_DB", filepath.Join(dataDir, "whatsapp.db"))
	if err := adoptLegacyWhatsappDatabase(dbPath); err != nil {
		log.Fatalf("legacy WhatsApp database migration: %v", err)
	}
	db, err := sql.Open("sqlite", "file:"+dbPath+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)")
	if err != nil {
		log.Fatalf("open sqlite: %v", err)
	}
	db.SetMaxOpenConns(1)
	if err := migrate(db); err != nil {
		log.Fatalf("migrate sqlite: %v", err)
	}
	logger := waLog.Stdout("whatsmeow-gateway", getenv("LOG_LEVEL", "INFO"), true)
	storeKey, err := whatsappStoreKey()
	if err != nil {
		log.Fatalf("whatsapp store encryption key: %v", err)
	}
	storeDB, err := openWhatsappStoreDB(dbPath, storeKey)
	if err != nil {
		log.Fatalf("open encrypted whatsmeow store: %v", err)
	}
	container := sqlstore.NewWithDB(storeDB, "sqlite", waLog.Stdout("whatsmeow-db", "ERROR", true))
	logger.Infof("upgrading WhatsApp session store")
	if err := container.Upgrade(context.Background()); err != nil {
		log.Fatalf("upgrade whatsmeow store: %v", err)
	}
	logger.Infof("encrypting WhatsApp session store")
	if err := migrateWhatsappStoreEncryption(context.Background(), storeDB, storeKey); err != nil {
		log.Fatalf("encrypt whatsmeow store: %v", err)
	}
	logger.Infof("WhatsApp session store ready")
	s := &server{
		db:         db,
		container:  container,
		log:        logger,
		runtime:    make(map[string]*runtimeInstance),
		adminKey:   os.Getenv("WHATSAPP_GATEWAY_KEY"),
		httpClient: &http.Client{Timeout: 15 * time.Second},
		mediaRoot:  getenv("WHATSAPP_MEDIA_ROOT", filepath.Join(dataDir, "files")),
	}
	s.startWebhookQueue()
	if err := s.restoreSessions(); err != nil {
		logger.Warnf("restore sessions: %v", err)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", s.health)
	mux.HandleFunc("GET /qr", s.withAuth(s.simpleQR))
	mux.HandleFunc("GET /status", s.withAuth(s.simpleStatus))
	mux.HandleFunc("POST /logout", s.withAuth(s.simpleLogout))
	mux.HandleFunc("POST /send", s.withAuth(s.simpleSend))
	mux.HandleFunc("POST /instances", s.withAuth(s.createInstance))
	mux.HandleFunc("POST /instances/{token}/connect", s.withAuth(s.connectInstance))
	mux.HandleFunc("GET /instances/{token}/status", s.withAuth(s.instanceStatus))
	mux.HandleFunc("GET /instances/{token}/qr", s.withAuth(s.instanceQR))
	mux.HandleFunc("POST /instances/{token}/logout", s.withAuth(s.instanceLogout))
	mux.HandleFunc("DELETE /instances/{id}", s.withAuth(s.deleteInstance))
	mux.HandleFunc("POST /instances/{token}/send-text", s.withAuth(s.sendText))
	mux.HandleFunc("POST /instances/{token}/send-file", s.withAuth(s.sendFile))
	mux.HandleFunc("POST /instances/{token}/send-sticker", s.withAuth(s.sendSticker))
	mux.HandleFunc("POST /instances/{token}/mark-read", s.withAuth(s.markRead))
	mux.HandleFunc("POST /instances/{token}/typing", s.withAuth(s.setTyping))
	mux.HandleFunc("POST /instances/{token}/react", s.withAuth(s.react))
	mux.HandleFunc("POST /instances/{token}/revoke", s.withAuth(s.revoke))
	mux.HandleFunc("POST /instances/{token}/download-media", s.withAuth(s.downloadMedia))
	mux.HandleFunc("POST /instances/{token}/history", s.withAuth(s.requestHistory))
	mux.HandleFunc("POST /instances/{token}/profile-photo", s.withAuth(s.profilePhoto))
	mux.HandleFunc("GET /instances/{token}/groups", s.withAuth(s.listGroups))
	mux.HandleFunc("GET /instances/{token}/groups/{jid}", s.withAuth(s.groupInfo))
	mux.HandleFunc("POST /instances/{token}/send-poll", s.withAuth(s.sendPoll))

	addr := getenv("LISTEN_ADDR", ":8080")
	httpServer := &http.Server{Addr: addr, Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	go func() {
		logger.Infof("listening on %s, state %s", addr, dbPath)
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("http: %v", err)
		}
	}()
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = httpServer.Shutdown(ctx)
	s.mu.Lock()
	for _, ri := range s.runtime {
		if ri.client != nil {
			ri.client.Disconnect()
		}
	}
	s.mu.Unlock()
	s.stopWebhookQueue()
	_ = container.Close()
	_ = db.Close()
}

// Pre-rebrand compose installations kept the gateway database in dougbot-data, which the compose file now exposes
// read-only at /var/lib/dougbot. Adopt it before sql.Open can create an empty whatsapp.db. A zero-length target is
// only a failed first open; a nonempty one is never overwritten.
func adoptLegacyWhatsappDatabase(dbPath string, legacyCandidates ...string) error {
	if filepath.Base(dbPath) != "whatsapp.db" {
		return nil
	}
	if info, err := os.Stat(dbPath); err == nil && info.Size() > 0 {
		return nil
	}
	candidates := legacyCandidates
	if len(candidates) == 0 {
		candidates = []string{
			"/var/lib/dougbot/whatsapp.db",
			"/var/lib/dougbot/data/whatsapp.db",
		}
	}
	legacy := ""
	for _, candidate := range candidates {
		if info, err := os.Stat(candidate); err == nil && info.Mode().IsRegular() {
			legacy = candidate
			break
		}
	}
	if legacy == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(dbPath), 0o755); err != nil {
		return err
	}
	for _, suffix := range []string{"", "-wal", "-shm"} {
		_ = os.Remove(dbPath + suffix)
	}
	log.Printf("legacy WhatsApp database detected at %s; migrating it to %s", legacy, dbPath)
	// Copy beside the target and rename only after success: a partial nonempty whatsapp.db must never
	// be mistaken later for the migrated database.
	temporary := dbPath + ".legacy-copy"
	for _, suffix := range []string{"", "-wal", "-shm"} {
		_ = os.Remove(temporary + suffix)
	}
	if err := vacuumCopySQLite(legacy, temporary); err == nil {
		if err := os.Rename(temporary, dbPath); err != nil {
			return err
		}
		log.Printf("legacy WhatsApp database migration completed successfully: %s -> %s", legacy, dbPath)
		return nil
	}
	for _, suffix := range []string{"", "-wal", "-shm"} {
		_ = os.Remove(temporary + suffix)
	}
	// A pre-upgrade service is stopped, so the offline bytes are stable. This fallback also covers a WAL file
	// SQLite cannot open read-only on the read-only legacy mount.
	if err := copyFile(legacy, temporary); err != nil {
		return err
	}
	if _, err := os.Stat(legacy + "-wal"); err == nil {
		if err := copyFile(legacy+"-wal", temporary+"-wal"); err != nil {
			_ = os.Remove(temporary)
			return err
		}
		// Rename the WAL before the main database. If the process dies between them, the next boot finds no
		// nonempty target database, removes the incomplete pair and retries the migration.
		if err := os.Rename(temporary+"-wal", dbPath+"-wal"); err != nil {
			_ = os.Remove(temporary)
			_ = os.Remove(temporary + "-wal")
			return err
		}
	}
	if err := os.Rename(temporary, dbPath); err != nil {
		_ = os.Remove(dbPath + "-wal")
		return err
	}
	log.Printf("legacy WhatsApp database migration completed successfully: %s -> %s", legacy, dbPath)
	return nil
}

func vacuumCopySQLite(from, to string) error {
	source, err := sql.Open("sqlite", "file:"+from+"?mode=ro")
	if err != nil {
		return err
	}
	defer source.Close()
	quoted := "'" + strings.ReplaceAll(to, "'", "''") + "'"
	_, err = source.Exec("VACUUM INTO " + quoted)
	return err
}

func copyFile(from, to string) error {
	in, err := os.Open(from)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(to, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(out, in)
	closeErr := out.Close()
	if copyErr != nil {
		_ = os.Remove(to)
		return copyErr
	}
	return closeErr
}

func getenv(name, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(name)); v != "" {
		return v
	}
	return fallback
}

func migrate(db *sql.DB) error {
	if _, err := db.Exec(`CREATE TABLE IF NOT EXISTS gateway_instances (
		id TEXT PRIMARY KEY,
		token TEXT NOT NULL UNIQUE,
		name TEXT NOT NULL,
		webhook_url TEXT NOT NULL DEFAULT '',
		status TEXT NOT NULL DEFAULT 'disconnected',
		qr_code TEXT NOT NULL DEFAULT '',
		qr_at INTEGER NOT NULL DEFAULT 0,
		device_jid TEXT NOT NULL DEFAULT '',
		phone TEXT NOT NULL DEFAULT '',
		push_name TEXT NOT NULL DEFAULT '',
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	)`); err != nil {
		return err
	}
	if _, err := db.Exec(`CREATE TABLE IF NOT EXISTS messages_queue (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		instance_id TEXT NOT NULL,
		event TEXT NOT NULL,
		url TEXT NOT NULL,
		body BLOB NOT NULL,
		status TEXT NOT NULL DEFAULT 'PENDING',
		attempts INTEGER NOT NULL DEFAULT 0,
		next_attempt_at INTEGER NOT NULL,
		last_error TEXT NOT NULL DEFAULT '',
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL,
		delivered_at INTEGER
	)`); err != nil {
		return err
	}
	_, err := db.Exec(`CREATE INDEX IF NOT EXISTS messages_queue_due ON messages_queue (status, next_attempt_at, id)`)
	return err
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("content-type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeError(w http.ResponseWriter, status int, err error) {
	writeJSON(w, status, map[string]any{"error": err.Error()})
}

func decode(r *http.Request, out any) error {
	defer r.Body.Close()
	dec := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 64<<20))
	dec.DisallowUnknownFields()
	return dec.Decode(out)
}

func (s *server) withAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.adminKey == "" {
			// Fail closed: compose may start before the shared key is configured, and the API can pair and send as a phone.
			writeJSON(w, 401, map[string]any{"error": "unauthorized"})
			return
		}
		key := r.Header.Get("apikey")
		if key == "" {
			key = strings.TrimPrefix(r.Header.Get("authorization"), "Bearer ")
		}
		allowed := key == s.adminKey
		if !allowed && key != "" {
			adminOnly := (r.Method == http.MethodPost && r.URL.Path == "/instances") ||
				(r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/connect")) ||
				(r.Method == http.MethodDelete && strings.HasPrefix(r.URL.Path, "/instances/"))
			pathRef := r.PathValue("token")
			switch {
			case adminOnly:
			case pathRef != "":
				// A digest proves its bearer knows the token even when the instance row is already gone; the handler
				// then answers the 404 the core reconciles, instead of hiding it behind a 401.
				if row, err := s.instanceByRef(r.Context(), pathRef); err == nil && key == row.Token {
					allowed = true
				} else if tokenRef(key) == pathRef {
					allowed = true
				}
			case pathRef == "":
				// The single-instance convenience routes accept any instance token.
				if _, err := s.instanceByToken(r.Context(), key); err == nil {
					allowed = true
				}
			}
		}
		if !allowed {
			writeJSON(w, 401, map[string]any{"error": "unauthorized"})
			return
		}
		next(w, r)
	}
}

func (s *server) adminRequest(r *http.Request) bool {
	key := r.Header.Get("apikey")
	if key == "" {
		key = strings.TrimPrefix(r.Header.Get("authorization"), "Bearer ")
	}
	return s.adminKey != "" && key == s.adminKey
}

func (s *server) health(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, 200, map[string]any{"status": "ok"})
}
