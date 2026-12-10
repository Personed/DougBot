package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net/http"
	"strings"
	"time"
)

func randomID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

func (s *server) createInstance(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Name  string `json:"name"`
		Token string `json:"token"`
	}
	if err := decode(r, &input); err != nil || input.Name == "" || input.Token == "" {
		writeJSON(w, 400, map[string]any{"error": "name and token are required"})
		return
	}
	row := &instanceRow{ID: randomID(), Token: input.Token, Name: input.Name, Status: "disconnected"}
	if err := s.insertInstance(r.Context(), row); err != nil {
		writeError(w, 500, err)
		return
	}
	writeJSON(w, 200, map[string]any{"data": map[string]any{"instanceId": row.ID}})
}

func (s *server) connectInstance(w http.ResponseWriter, r *http.Request) {
	token := r.PathValue("token")
	row, err := s.instanceByToken(r.Context(), token)
	if err != nil {
		writeError(w, 404, err)
		return
	}
	var input struct {
		WebhookURL string `json:"webhookUrl"`
	}
	if err := decode(r, &input); err != nil {
		writeError(w, 400, err)
		return
	}
	row.WebhookURL = input.WebhookURL
	if err := s.updateWebhook(r.Context(), row.ID, input.WebhookURL); err != nil {
		writeError(w, 500, err)
		return
	}
	if _, err := s.ensureClient(r.Context(), row); err != nil {
		writeError(w, 500, err)
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true})
}

func connectionState(row *instanceRow, connected, loggedIn bool) string {
	if loggedIn && connected {
		return "connected"
	}
	if row.Status == "logged_out" {
		return "logged_out"
	}
	if row.QRCode != "" && time.Now().Unix()-row.QRAt < 120 {
		return "qr_ready"
	}
	return "disconnected"
}

func (s *server) statusFor(row *instanceRow) map[string]any {
	connected, loggedIn := false, false
	if ri := s.runtimeFor(row); ri != nil {
		ri.mu.Lock()
		if ri.client != nil {
			connected = ri.client.IsConnected()
			loggedIn = ri.client.IsLoggedIn()
		}
		ri.mu.Unlock()
	}
	return map[string]any{
		"connected": connected,
		"loggedIn":  loggedIn,
		"state":     connectionState(row, connected, loggedIn),
		"phone":     row.Phone,
		"name":      row.PushName,
	}
}

func (s *server) instanceStatus(w http.ResponseWriter, r *http.Request) {
	row, err := s.instanceByToken(r.Context(), r.PathValue("token"))
	if err != nil {
		writeError(w, 404, err)
		return
	}
	writeJSON(w, 200, s.statusFor(row))
}

func (s *server) instanceQR(w http.ResponseWriter, r *http.Request) {
	row, err := s.instanceByToken(r.Context(), r.PathValue("token"))
	if err != nil {
		writeError(w, 404, err)
		return
	}
	answer := map[string]any{"qr": row.QRCode, "state": s.statusFor(row)["state"]}
	if code := qrCodeText(row.QRCode); code != "" {
		answer["code"] = code
	}
	writeJSON(w, 200, answer)
}

func qrCodeText(image string) string {
	if i := strings.IndexByte(image, '|'); i >= 0 {
		return image[i+1:]
	}
	return ""
}

func (s *server) logoutRow(ctx context.Context, row *instanceRow) error {
	ri := s.runtimeFor(row)
	ri.mu.Lock()
	defer ri.mu.Unlock()
	if ri.client != nil {
		if ri.client.IsLoggedIn() {
			if err := ri.client.Logout(ctx); err != nil {
				return err
			}
		}
		ri.client.Disconnect()
		if ri.client.Store != nil && ri.client.Store.ID != nil {
			_ = ri.client.Store.Delete(ctx)
		}
		ri.client = nil
	}
	row.Status = "logged_out"
	row.QRCode = ""
	row.QRAt = 0
	row.DeviceJID = ""
	row.Phone = ""
	row.PushName = ""
	return s.updateInstance(ctx, row)
}

func (s *server) instanceLogout(w http.ResponseWriter, r *http.Request) {
	row, err := s.instanceByToken(r.Context(), r.PathValue("token"))
	if err != nil {
		writeError(w, 404, err)
		return
	}
	if err := s.logoutRow(r.Context(), row); err != nil {
		writeError(w, 500, err)
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true})
}

func (s *server) deleteInstance(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	row, err := s.instanceByID(r.Context(), id)
	if err != nil {
		writeError(w, 404, err)
		return
	}
	_ = s.logoutRow(r.Context(), row)
	s.mu.Lock()
	delete(s.runtime, id)
	s.mu.Unlock()
	if err := s.deleteInstanceRow(r.Context(), id); err != nil {
		writeError(w, 500, err)
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true})
}

func (s *server) simpleRow(r *http.Request) (*instanceRow, error) {
	key := r.Header.Get("apikey")
	if key == "" {
		key = strings.TrimPrefix(r.Header.Get("authorization"), "Bearer ")
	}
	if key != "" && key != s.adminKey {
		// An instance token scopes even the single-instance convenience routes to its own number.
		return s.instanceByToken(r.Context(), key)
	}
	if token := r.URL.Query().Get("token"); token != "" {
		return s.instanceByToken(r.Context(), token)
	}
	return s.firstInstance(r.Context())
}

func (s *server) simpleStatus(w http.ResponseWriter, r *http.Request) {
	row, err := s.simpleRow(r)
	if errors.Is(err, errNotFound) {
		writeJSON(w, 200, map[string]any{"connected": false, "loggedIn": false, "state": "disconnected", "phone": "", "name": ""})
		return
	}
	if err != nil {
		writeError(w, 404, err)
		return
	}
	writeJSON(w, 200, s.statusFor(row))
}

func (s *server) simpleQR(w http.ResponseWriter, r *http.Request) {
	row, err := s.simpleRow(r)
	if errors.Is(err, errNotFound) {
		writeJSON(w, 200, map[string]any{"qr": "", "state": "disconnected"})
		return
	}
	if err != nil {
		writeError(w, 404, err)
		return
	}
	writeJSON(w, 200, map[string]any{"qr": row.QRCode, "state": s.statusFor(row)["state"]})
}

func (s *server) simpleLogout(w http.ResponseWriter, r *http.Request) {
	row, err := s.simpleRow(r)
	if err != nil {
		writeError(w, 404, err)
		return
	}
	if err := s.logoutRow(r.Context(), row); err != nil {
		writeError(w, 500, err)
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true})
}

func errMissingClient() error { return errors.New("whatsapp session is not connected") }
