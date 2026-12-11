package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	qrcode "github.com/skip2/go-qrcode"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/store"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	waLog "go.mau.fi/whatsmeow/util/log"
)

func (s *server) restoreSessions() error {
	rows, err := s.listInstances(context.Background())
	if err != nil {
		return err
	}
	for _, row := range rows {
		if row.DeviceJID == "" {
			continue
		}
		if _, err := s.ensureClient(context.Background(), row); err != nil {
			s.log.Warnf("restore %s: %v", row.ID, err)
		}
	}
	return nil
}

func (s *server) runtimeFor(row *instanceRow) *runtimeInstance {
	s.mu.Lock()
	defer s.mu.Unlock()
	ri := s.runtime[row.ID]
	if ri == nil {
		ri = &runtimeInstance{row: row}
		s.runtime[row.ID] = ri
	} else {
		ri.row = row
	}
	return ri
}

func (s *server) ensureClient(ctx context.Context, row *instanceRow) (*runtimeInstance, error) {
	ri := s.runtimeFor(row)
	ri.mu.Lock()
	defer ri.mu.Unlock()
	if ri.client != nil {
		return ri, nil
	}
	var device *store.Device
	if row.DeviceJID != "" {
		jid, err := types.ParseJID(row.DeviceJID)
		if err != nil {
			return nil, fmt.Errorf("stored device jid: %w", err)
		}
		device, err = s.container.GetDevice(ctx, jid)
		if err != nil {
			return nil, fmt.Errorf("stored device: %w", err)
		}
	}
	if device == nil {
		device = s.container.NewDevice()
	}
	client := whatsmeow.NewClient(device, waLog.Stdout("whatsmeow/"+row.ID, getenv("LOG_LEVEL", "INFO"), true))
	client.EnableAutoReconnect = true
	client.InitialAutoReconnect = true
	client.AutoTrustIdentity = true
	client.AutomaticMessageRerequestFromPhone = true
	client.UseRetryMessageStore = true
	client.AutoReconnectHook = func(err error) bool {
		s.log.Warnf("%s reconnect after %v", row.ID, err)
		return true
	}
	client.AddEventHandler(func(evt any) {
		s.handleWhatsAppEvent(ri, evt)
	})
	ri.client = client
	go s.connectRuntime(ri)
	return ri, nil
}

func (s *server) connectRuntime(ri *runtimeInstance) {
	ri.mu.Lock()
	client := ri.client
	ri.mu.Unlock()
	if client == nil || client.IsConnected() {
		return
	}
	if err := client.Connect(); err != nil && !errors.Is(err, whatsmeow.ErrAlreadyConnected) {
		s.log.Warnf("%s connect: %v", ri.row.ID, err)
		ri.mu.Lock()
		ri.row.Status = "disconnected"
		_ = s.updateInstance(context.Background(), ri.row)
		ri.mu.Unlock()
	}
}

func qrPNG(code string) string {
	png, err := qrcode.Encode(code, qrcode.Medium, 256)
	if err != nil {
		return ""
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(png)
}

func qrCodeTimeout(count int) time.Duration {
	if count == 6 {
		return 60 * time.Second
	}
	return 20 * time.Second
}

func (s *server) rotateQRCodes(ri *runtimeInstance, seq int, codes []string, delay time.Duration) {
	for _, code := range codes {
		timer := time.NewTimer(delay)
		<-timer.C
		ri.mu.Lock()
		row := ri.row
		if ri.qrSeq != seq || row == nil || row.Status != "qr_ready" {
			ri.mu.Unlock()
			return
		}
		image := qrPNG(code)
		row.QRCode = image
		row.QRAt = time.Now().Unix()
		_ = s.updateInstance(context.Background(), row)
		ri.mu.Unlock()
		s.emitEvent(row, "QRCode", map[string]any{"qrcode": image, "code": code})
	}
}

func (s *server) handleWhatsAppEvent(ri *runtimeInstance, evt any) {
	ri.mu.Lock()
	row := ri.row
	ri.mu.Unlock()
	if row == nil {
		return
	}
	ctx := context.Background()
	switch e := evt.(type) {
	case *events.QR:
		if len(e.Codes) == 0 {
			return
		}
		code := e.Codes[0]
		image := qrPNG(code)
		ri.mu.Lock()
		ri.qrSeq++
		seq := ri.qrSeq
		row.Status = "qr_ready"
		row.QRCode = image
		row.QRAt = time.Now().Unix()
		_ = s.updateInstance(ctx, row)
		ri.mu.Unlock()
		s.emitEvent(row, "QRCode", map[string]any{"qrcode": image, "code": code})
		if len(e.Codes) > 1 {
			go s.rotateQRCodes(ri, seq, append([]string(nil), e.Codes[1:]...), qrCodeTimeout(len(e.Codes)))
		}
	case *events.PairSuccess:
		ri.mu.Lock()
		row.DeviceJID = e.ID.String()
		row.Phone = e.ID.User
		row.Status = "connected"
		row.QRCode = ""
		row.QRAt = 0
		_ = s.updateInstance(ctx, row)
		ri.mu.Unlock()
		s.emitEvent(row, "PairSuccess", map[string]any{"jid": e.ID.String(), "pushName": row.PushName})
	case *events.Connected:
		ri.mu.Lock()
		row.Status = "connected"
		row.QRCode = ""
		row.QRAt = 0
		if ri.client != nil && ri.client.Store.ID != nil {
			row.DeviceJID = ri.client.Store.ID.String()
			row.Phone = ri.client.Store.ID.User
		}
		if ri.client != nil {
			row.PushName = ri.client.Store.PushName
		}
		_ = s.updateInstance(ctx, row)
		ri.mu.Unlock()
		s.emitEvent(row, "Connected", map[string]any{"jid": row.DeviceJID, "pushName": row.PushName})
	case *events.Disconnected:
		ri.mu.Lock()
		if row.Status != "logged_out" {
			row.Status = "disconnected"
			_ = s.updateInstance(ctx, row)
		}
		ri.mu.Unlock()
		s.emitEvent(row, "Disconnected", map[string]any{})
	case *events.LoggedOut:
		ri.mu.Lock()
		row.Status = "logged_out"
		row.QRCode = ""
		row.QRAt = 0
		_ = s.updateInstance(ctx, row)
		ri.mu.Unlock()
		s.emitEvent(row, "LoggedOut", map[string]any{"reason": e.Reason.String()})
	case *events.Message:
		if e.Message == nil {
			return
		}
		s.emitEvent(row, "Message", e)
	case *events.Receipt:
		state := ""
		switch e.Type {
		case types.ReceiptTypeRead:
			state = "Read"
		case types.ReceiptTypeReadSelf:
			state = "ReadSelf"
		case types.ReceiptTypeDelivered:
			state = "Delivered"
		}
		if state == "" {
			return
		}
		s.emitEventState(row, "Receipt", e, state)
	case *events.HistorySync:
		s.emitEvent(row, "HistorySync", e)
	}
}

func (s *server) emitEvent(row *instanceRow, event string, data any) {
	s.emitEventState(row, event, data, "")
}

func (s *server) emitEventState(row *instanceRow, event string, data any, state string) {
	payload := map[string]any{
		"event":         event,
		"data":          data,
		"instanceId":    row.ID,
		"instanceToken": row.Token,
		"instanceName":  row.Name,
	}
	if state != "" {
		payload["state"] = state
	}
	body, err := json.Marshal(payload)
	if err != nil {
		s.log.Warnf("marshal webhook %s: %v", event, err)
		return
	}
	if row.WebhookURL == "" {
		return
	}
	go s.postWebhook(fixedWebhookURL(row.WebhookURL), event, body)
}

func fixedWebhookURL(raw string) string {
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return raw
	}
	// Instances paired before the fixed webhook route carry the per-number secret in their stored path. Keep them
	// working without putting that secret in a request path visible to edge analytics; the event body already carries
	// the instance token the core checks.
	if strings.HasPrefix(parsed.Path, "/api/webhooks/whatsapp/") {
		parsed.Path = "/api/webhooks/whatsapp"
		parsed.RawPath = ""
	}
	return parsed.String()
}

func webhookOrigin(raw string) string {
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return "webhook"
	}
	return parsed.Scheme + "://" + parsed.Host
}

func (s *server) postWebhook(url string, event string, body []byte) {
	delay := 250 * time.Millisecond
	var lastErr error
	for attempt := 0; attempt < 4; attempt++ {
		req, err := http.NewRequest(http.MethodPost, url, bytes.NewReader(body))
		if err != nil {
			return
		}
		req.Header.Set("content-type", "application/json")
		req.Header.Set("authorization", webhookAuthorization(s.adminKey))
		resp, err := s.httpClient.Do(req)
		if err == nil {
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1024))
			_ = resp.Body.Close()
			if resp.StatusCode >= 200 && resp.StatusCode < 300 {
				return
			}
			err = fmt.Errorf("webhook status %d", resp.StatusCode)
		}
		lastErr = err
		time.Sleep(delay)
		delay *= 2
		if delay > 4*time.Second {
			delay = 4 * time.Second
		}
	}
	s.log.Errorf("webhook %s delivery failed: %s: %v", event, webhookOrigin(url), lastErr)
}
