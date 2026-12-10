package main

import (
	"bytes"
	"database/sql"
	"mime/multipart"

	"go.mau.fi/whatsmeow"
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
	path := filepath.Join(t.TempDir(), "whatsapp.db")
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := migrate(db); err != nil {
		t.Fatal(err)
	}
	return &server{db: db, adminKey: "admin", runtime: make(map[string]*runtimeInstance), mediaRoot: t.TempDir()}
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
	hook := "http://dougbot:3000/api/webhooks/whatsapp/hook-secret"
	good := "http://dougbot:3000/api/webhooks/whatsapp-sticker/msg?e=1&s=sig"
	for raw, want := range map[string]bool{
		good: true,
		"http://dougbot:3000/api/webhooks/whatsapp/hook-secret":  false,
		"http://dougbot:3000/api/app/organizations":              false,
		"http://169.254.169.254/latest/meta-data":                false,
		"https://dougbot:3000/api/webhooks/whatsapp-sticker/msg": false,
		"ftp://dougbot:3000/api/webhooks/whatsapp-sticker/msg":   false,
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
