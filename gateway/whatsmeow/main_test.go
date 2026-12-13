package main

import (
	"bytes"
	"database/sql"
	"mime/multipart"
	"sync/atomic"

	"go.mau.fi/whatsmeow"
	waLog "go.mau.fi/whatsmeow/util/log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func testServer(t *testing.T) *server {
	t.Helper()
	return testServerAt(t, filepath.Join(t.TempDir(), "whatsapp.db"))
}

func testServerAt(t *testing.T, path string) *server {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)")
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = db.Close() })
	if err := migrate(db); err != nil {
		t.Fatal(err)
	}
	s := &server{
		db:         db,
		adminKey:   "admin",
		log:        waLog.Noop,
		runtime:    make(map[string]*runtimeInstance),
		httpClient: &http.Client{Timeout: 2 * time.Second},
		mediaRoot:  t.TempDir(),
	}
	t.Cleanup(s.stopWebhookQueue)
	return s
}

func waitForQueueStatus(t *testing.T, s *server, id int64, want string) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		var status string
		if err := s.db.QueryRow(`SELECT status FROM messages_queue WHERE id = ?`, id).Scan(&status); err == nil && status == want {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	var status, lastError string
	var attempts int
	_ = s.db.QueryRow(`SELECT status, attempts, last_error FROM messages_queue WHERE id = ?`, id).Scan(&status, &attempts, &lastError)
	t.Fatalf("queue row %d did not reach %s: status=%s attempts=%d error=%s", id, want, status, attempts, lastError)
}

func TestInstanceStore(t *testing.T) {
	s := testServer(t)
	row := &instanceRow{ID: "one", Token: "tok", Name: "Comercial"}
	if err := s.insertInstance(t.Context(), row); err != nil {
		t.Fatal(err)
	}
	got, err := s.instanceByToken(t.Context(), "tok")
	if err != nil {
		t.Fatal(err)
	}
	if got.ID != "one" || got.Status != "disconnected" {
		t.Fatalf("unexpected row: %+v", got)
	}
	got.Status = "connected"
	got.DeviceJID = "5511999990000:3@s.whatsapp.net"
	if err := s.updateInstance(t.Context(), got); err != nil {
		t.Fatal(err)
	}
	again, err := s.instanceByID(t.Context(), "one")
	if err != nil {
		t.Fatal(err)
	}
	if again.Status != "connected" || again.DeviceJID != got.DeviceJID {
		t.Fatalf("update did not persist: %+v", again)
	}
	if err := s.deleteInstanceRow(t.Context(), "one"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.instanceByID(t.Context(), "one"); err != errNotFound {
		t.Fatalf("deleted row err=%v", err)
	}
}

func TestAuthScopesInstanceTokens(t *testing.T) {
	s := testServer(t)
	if err := s.insertInstance(t.Context(), &instanceRow{ID: "one", Token: "tok", Name: "Comercial"}); err != nil {
		t.Fatal(err)
	}
	ok := func(w http.ResponseWriter, _ *http.Request) { writeJSON(w, 200, map[string]any{"ok": true}) }
	handler := s.withAuth(ok)

	code := func(method, path, key string) int {
		req := httptest.NewRequest(method, path, nil)
		if key != "" {
			req.Header.Set("apikey", key)
		}
		rec := httptest.NewRecorder()
		handler(rec, req)
		return rec.Code
	}

	if got := code(http.MethodPost, "/instances", "tok"); got != 401 {
		t.Fatalf("instance token could use admin route: %d", got)
	}
	if got := code(http.MethodPost, "/instances", "admin"); got != 200 {
		t.Fatalf("admin key refused: %d", got)
	}

	// Instance routes carry only the token's digest in their path; the token itself stays in the apikey header.
	mux := http.NewServeMux()
	mux.HandleFunc("GET /instances/{token}/status", s.withAuth(s.instanceStatus))
	mux.HandleFunc("POST /instances/{token}/connect", s.withAuth(ok))
	for _, pathToken := range []string{"tok", tokenRef("tok")} {
		for _, tc := range []struct {
			key  string
			want int
		}{{"tok", 200}, {"wrong", 401}, {"admin", 200}, {tokenRef("tok"), 401}} {
			req := httptest.NewRequest(http.MethodGet, "/instances/"+pathToken+"/status", nil)
			req.Header.Set("apikey", tc.key)
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)
			if rec.Code != tc.want {
				t.Fatalf("status %s with %s: got %d want %d", pathToken, tc.key, rec.Code, tc.want)
			}
		}
	}

	for _, tc := range []struct {
		key  string
		want int
	}{{"tok", 401}, {"admin", 200}} {
		req := httptest.NewRequest(http.MethodPost, "/instances/"+tokenRef("tok")+"/connect", nil)
		req.Header.Set("apikey", tc.key)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != tc.want {
			t.Fatalf("connect with %s: got %d want %d", tc.key, rec.Code, tc.want)
		}
	}
}

func TestMissingInstanceAnswersNotFoundToTokenPreimage(t *testing.T) {
	s := testServer(t)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /instances/{token}/status", s.withAuth(s.instanceStatus))
	for _, tc := range []struct {
		key  string
		want int
	}{{"tok", 404}, {"wrong", 401}, {tokenRef("tok"), 401}} {
		req := httptest.NewRequest(http.MethodGet, "/instances/"+tokenRef("tok")+"/status", nil)
		req.Header.Set("apikey", tc.key)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != tc.want {
			t.Fatalf("missing instance with %s: got %d want %d (%s)", tc.key, rec.Code, tc.want, rec.Body.String())
		}
	}
}

func TestAuthFailsClosedWithoutAdminKey(t *testing.T) {
	s := testServer(t)
	s.adminKey = ""
	ok := func(w http.ResponseWriter, _ *http.Request) { writeJSON(w, 200, map[string]any{"ok": true}) }
	req := httptest.NewRequest(http.MethodGet, "/status", nil)
	rec := httptest.NewRecorder()
	s.withAuth(ok)(rec, req)
	if rec.Code != 401 {
		t.Fatalf("keyless gateway answered %d", rec.Code)
	}
}

func TestSimpleSessionRoutesBeforeFirstInstance(t *testing.T) {
	s := testServer(t)
	for path, handler := range map[string]http.HandlerFunc{"/status": s.simpleStatus, "/qr": s.simpleQR} {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.Header.Set("apikey", "admin")
		rec := httptest.NewRecorder()
		s.withAuth(handler)(rec, req)
		if rec.Code != 200 || !strings.Contains(rec.Body.String(), "disconnected") {
			t.Fatalf("%s before first instance: %d %s", path, rec.Code, rec.Body.String())
		}
	}
}

func TestFixedWebhookURLRemovesLegacySecretPath(t *testing.T) {
	got := fixedWebhookURL("https://example.test/api/webhooks/whatsapp/secret-token?x=1")
	if got != "https://example.test/api/webhooks/whatsapp?x=1" {
		t.Fatalf("fixed webhook url: %s", got)
	}
	other := fixedWebhookURL("https://example.test/api/webhooks/whatsapp-meta/secret-token")
	if other != "https://example.test/api/webhooks/whatsapp-meta/secret-token" {
		t.Fatalf("meta webhook changed: %s", other)
	}
}

func TestWebhookOriginHidesSecretPathAndQuery(t *testing.T) {
	got := webhookOrigin("https://example.test/api/webhooks/whatsapp/secret-token?x=1")
	if got != "https://example.test" {
		t.Fatalf("origin %q", got)
	}
}

func TestLocalMediaPathStaysInSharedFiles(t *testing.T) {
	root := t.TempDir()
	outside := filepath.Join(t.TempDir(), "secret.db")
	if err := os.WriteFile(outside, []byte("secret"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := localMediaPath(root, outside); err == nil {
		t.Fatal("absolute path outside media root accepted")
	}
	if _, err := localMediaPath(root, "../secret.db"); err == nil {
		t.Fatal("relative escape accepted")
	}
	link := filepath.Join(root, "link")
	if err := os.Symlink(outside, link); err != nil {
		t.Fatal(err)
	}
	if _, err := localMediaPath(root, link); err == nil {
		t.Fatal("symlink outside media root accepted")
	}
	inside := filepath.Join(root, "audio.ogg")
	if err := os.WriteFile(inside, []byte("ogg"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got, err := localMediaPath(root, "audio.ogg"); err != nil || got != inside {
		t.Fatalf("inside path %q %v", got, err)
	}
}

func TestMediaPathNeedsAdminKey(t *testing.T) {
	s := testServer(t)
	req := httptest.NewRequest(http.MethodPost, "/send", nil)
	req.Header.Set("apikey", "tok")
	if s.adminRequest(req) {
		t.Fatal("instance token accepted as admin")
	}
	req.Header.Set("apikey", "admin")
	if !s.adminRequest(req) {
		t.Fatal("admin key refused")
	}
}

func TestStickerURLAllowedOnlySignedWebhookOrigin(t *testing.T) {
	hook := "http://talos:3000/api/webhooks/whatsapp/hook-secret"
	good := "http://talos:3000/api/webhooks/whatsapp-sticker/msg?e=1&s=sig"
	for raw, want := range map[string]bool{
		good: true,
		"http://talos:3000/api/webhooks/whatsapp/hook-secret":  false,
		"http://talos:3000/api/app/organizations":              false,
		"http://169.254.169.254/latest/meta-data":              false,
		"https://talos:3000/api/webhooks/whatsapp-sticker/msg": false,
		"ftp://talos:3000/api/webhooks/whatsapp-sticker/msg":   false,
	} {
		if got := stickerURLAllowed(hook, raw); got != want {
			t.Fatalf("%s: got %v want %v", raw, got, want)
		}
	}
}

func TestStickerUploadsUseImageKeys(t *testing.T) {
	if got := mediaType("sticker"); got != whatsmeow.MediaImage {
		t.Fatalf("sticker media keys %q", got)
	}
}

func TestQRRotationPublishesLaterCodes(t *testing.T) {
	s := testServer(t)
	row := &instanceRow{ID: "one", Token: "tok", Name: "Comercial", Status: "qr_ready", QRCode: "first"}
	if err := s.insertInstance(t.Context(), row); err != nil {
		t.Fatal(err)
	}
	ri := &runtimeInstance{row: row, qrSeq: 1}
	go s.rotateQRCodes(ri, 1, []string{"second"}, time.Millisecond)
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		got, err := s.instanceByID(t.Context(), "one")
		if err == nil && strings.Contains(got.QRCode, "base64,") {
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("later QR code was not published")
}

func TestQRRotationStopsAfterPairing(t *testing.T) {
	s := testServer(t)
	row := &instanceRow{ID: "one", Token: "tok", Name: "Comercial", Status: "connected", QRCode: ""}
	ri := &runtimeInstance{row: row, qrSeq: 1}
	s.rotateQRCodes(ri, 1, []string{"second"}, time.Millisecond)
	if row.QRCode != "" {
		t.Fatal("paired session received a stale QR code")
	}
}

func TestParseMultipartFileStaysAStream(t *testing.T) {
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, err := writer.CreateFormFile("file", "voice.ogg")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write([]byte("ogg bytes")); err != nil {
		t.Fatal(err)
	}
	if err := writer.WriteField("to", "5511999990000"); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/send-file", &body)
	req.Header.Set("content-type", writer.FormDataContentType())
	in, err := parseFileInput(req, t.TempDir(), false)
	if err != nil {
		t.Fatal(err)
	}
	defer in.close()
	if in.Reader == nil || in.Size != int64(len("ogg bytes")) || len(in.Bytes) != 0 {
		t.Fatalf("file was not kept as a stream: %+v", in)
	}
}

func TestParseWhatsAppJID(t *testing.T) {
	jid, err := parseWhatsAppJID("+55 11 99999-0000")
	if err != nil || jid.String() != "5511999990000@s.whatsapp.net" {
		t.Fatalf("formatted phone jid: %v %v", jid, err)
	}
	jid, err = parseWhatsAppJID("+5511999990000")
	if err != nil || jid.String() != "5511999990000@s.whatsapp.net" {
		t.Fatalf("phone jid: %v %v", jid, err)
	}
	if _, err := parseWhatsAppJID(""); err == nil {
		t.Fatal("empty recipient accepted")
	}
}

func TestLegacyWhatsappDatabaseIsVacuumCopied(t *testing.T) {
	dir := t.TempDir()
	legacy := filepath.Join(dir, "legacy", "whatsapp.db")
	if err := os.MkdirAll(filepath.Dir(legacy), 0o755); err != nil {
		t.Fatal(err)
	}
	source, err := sql.Open("sqlite", "file:"+legacy)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := source.Exec("CREATE TABLE kept (value TEXT); INSERT INTO kept VALUES ('copied')"); err != nil {
		t.Fatal(err)
	}
	if err := source.Close(); err != nil {
		t.Fatal(err)
	}

	target := filepath.Join(dir, "target", "whatsapp.db")
	if err := adoptLegacyWhatsappDatabase(target, legacy); err != nil {
		t.Fatal(err)
	}
	adopted, err := sql.Open("sqlite", "file:"+target+"?mode=ro")
	if err != nil {
		t.Fatal(err)
	}
	defer adopted.Close()
	var value string
	if err := adopted.QueryRow("SELECT value FROM kept").Scan(&value); err != nil || value != "copied" {
		t.Fatalf("copied value %q err=%v", value, err)
	}
	if _, err := os.Stat(legacy); err != nil {
		t.Fatalf("legacy source removed: %v", err)
	}
}

func TestLegacyWhatsappDatabaseIsAdoptedWithoutOverwriting(t *testing.T) {
	dir := t.TempDir()
	legacy := filepath.Join(dir, "legacy", "whatsapp.db")
	if err := os.MkdirAll(filepath.Dir(legacy), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(legacy, []byte("legacy"), 0o600); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(dir, "target", "whatsapp.db")
	if err := adoptLegacyWhatsappDatabase(target, legacy); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(target)
	if err != nil || string(got) != "legacy" {
		t.Fatalf("adopted target %q err=%v", got, err)
	}
	if err := os.WriteFile(target, []byte("current"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := adoptLegacyWhatsappDatabase(target, legacy); err != nil {
		t.Fatal(err)
	}
	got, err = os.ReadFile(target)
	if err != nil || string(got) != "current" {
		t.Fatalf("target overwritten %q err=%v", got, err)
	}
	if _, err := os.Stat(legacy); err != nil {
		t.Fatalf("legacy source removed: %v", err)
	}
}

func TestWebhookQueueIsWrittenBeforeDeliveryAndRetriesUntilDelivered(t *testing.T) {
	release := make(chan struct{})
	var calls atomic.Int32
	hook := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		call := calls.Add(1)
		if call == 1 {
			<-release
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		if call == 2 {
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		if got := r.Header.Get("authorization"); got != webhookAuthorization("admin") {
			t.Errorf("webhook authorization %q", got)
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer hook.Close()

	s := testServer(t)
	row := &instanceRow{ID: "one", Token: "tok", Name: "Comercial", WebhookURL: hook.URL}
	s.emitEvent(row, "Message", map[string]any{"id": "m1"})

	var id int64
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		err := s.db.QueryRow(`SELECT id FROM messages_queue WHERE instance_id = 'one' AND event = 'Message'`).Scan(&id)
		if err == nil {
			break
		}
		time.Sleep(time.Millisecond)
	}
	if id == 0 {
		t.Fatal("webhook event was not persisted before delivery")
	}
	var status string
	if err := s.db.QueryRow(`SELECT status FROM messages_queue WHERE id = ?`, id).Scan(&status); err != nil {
		t.Fatal(err)
	}
	if status != webhookStatusPending {
		t.Fatalf("first in-flight delivery was not left pending: %s", status)
	}
	close(release)
	waitForQueueStatus(t, s, id, webhookStatusDelivered)
	if got := calls.Load(); got != 3 {
		t.Fatalf("webhook calls: got %d want 3", got)
	}
	var attempts int
	var deliveredAt sql.NullInt64
	if err := s.db.QueryRow(`SELECT attempts, delivered_at FROM messages_queue WHERE id = ?`, id).Scan(&attempts, &deliveredAt); err != nil {
		t.Fatal(err)
	}
	if attempts != 2 || !deliveredAt.Valid {
		t.Fatalf("delivered row attempts=%d delivered_at=%v", attempts, deliveredAt)
	}
}

func TestWebhookQueuePrunesOldDeliveredRows(t *testing.T) {
	hook := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	defer hook.Close()

	s := testServer(t)
	if err := s.enqueueWebhook("one", "Message", hook.URL, []byte(`{"event":"new"}`)); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec(
		`INSERT INTO messages_queue
		 (instance_id, event, url, body, status, attempts, next_attempt_at, created_at, updated_at, delivered_at)
		 VALUES ('one', 'Message', ?, '{}', ?, 1, 0, 0, 0, ?)`,
		hook.URL,
		webhookStatusDelivered,
		time.Now().Add(-webhookDeliveredLifetime-time.Minute).UnixMilli(),
	); err != nil {
		t.Fatal(err)
	}
	s.signalWebhookQueue()
	var newID int64
	if err := s.db.QueryRow(`SELECT MIN(id) FROM messages_queue`).Scan(&newID); err != nil {
		t.Fatal(err)
	}
	waitForQueueStatus(t, s, newID, webhookStatusDelivered)
	var oldRows int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM messages_queue WHERE id <> ?`, newID).Scan(&oldRows); err != nil {
		t.Fatal(err)
	}
	if oldRows != 0 {
		t.Fatalf("old delivered rows left: %d", oldRows)
	}
}

func TestWebhookQueueDeadLettersAfterTheAttemptLimit(t *testing.T) {
	hook := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer hook.Close()

	s := testServer(t)
	body := []byte(`{"event":"Message"}`)
	if err := s.enqueueWebhook("one", "Message", hook.URL, body); err != nil {
		t.Fatal(err)
	}
	var id int64
	if err := s.db.QueryRow(`SELECT id FROM messages_queue`).Scan(&id); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec(`UPDATE messages_queue SET attempts = ? WHERE id = ?`, webhookMaxAttempts-1, id); err != nil {
		t.Fatal(err)
	}
	s.signalWebhookQueue()
	waitForQueueStatus(t, s, id, webhookStatusFailed)
	var attempts int
	var lastError string
	if err := s.db.QueryRow(`SELECT attempts, last_error FROM messages_queue WHERE id = ?`, id).Scan(&attempts, &lastError); err != nil {
		t.Fatal(err)
	}
	if attempts != webhookMaxAttempts || !strings.Contains(lastError, "webhook status 500") {
		t.Fatalf("dead-letter row attempts=%d error=%q", attempts, lastError)
	}
}

func TestWebhookQueueSurvivesAGatewayRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "whatsapp.db")
	first := testServerAt(t, path)
	if err := first.enqueueWebhook("one", "Message", "http://127.0.0.1:1/unreachable", []byte(`{"event":"Message"}`)); err != nil {
		t.Fatal(err)
	}
	first.stopWebhookQueue()

	var delivered atomic.Bool
	hook := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		delivered.Store(true)
		w.WriteHeader(http.StatusNoContent)
	}))
	defer hook.Close()
	if _, err := first.db.Exec(`UPDATE messages_queue SET url = ?, next_attempt_at = 0`, hook.URL); err != nil {
		t.Fatal(err)
	}
	// Closing the first handle and opening the same file again is the restart boundary: the pending row is the only carrier.
	if err := first.db.Close(); err != nil {
		t.Fatal(err)
	}

	second := testServerAt(t, path)
	second.signalWebhookQueue()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) && !delivered.Load() {
		time.Sleep(5 * time.Millisecond)
	}
	if !delivered.Load() {
		t.Fatal("pending webhook was not delivered after restart")
	}
	var status string
	if err := second.db.QueryRow(`SELECT status FROM messages_queue`).Scan(&status); err != nil {
		t.Fatal(err)
	}
	if status != webhookStatusDelivered {
		t.Fatalf("restarted queue status %s", status)
	}
}

func TestWebhookBackoffGrowsExponentiallyAndIsCapped(t *testing.T) {
	for failure, want := range map[int]time.Duration{
		0:  250 * time.Millisecond,
		1:  500 * time.Millisecond,
		2:  time.Second,
		10: 4*time.Minute + 16*time.Second,
		11: 5 * time.Minute,
		20: 5 * time.Minute,
	} {
		if got := webhookBackoff(failure); got != want {
			t.Fatalf("backoff(%d)=%s want %s", failure, got, want)
		}
	}
}
