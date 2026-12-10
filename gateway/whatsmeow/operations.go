package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/types"
	"google.golang.org/protobuf/proto"
)

type sendResponse struct {
	Info    map[string]any `json:"Info"`
	Message any            `json:"Message"`
}

func parseWhatsAppJID(value string) (types.JID, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return types.EmptyJID, errors.New("empty recipient")
	}
	if !strings.Contains(value, "@") {
		// People write phone numbers with spaces, parentheses and dashes; letters and symbols stay invalid.
		for _, r := range value {
			if (r < '0' || r > '9') && r != '+' && r != ' ' && r != '-' && r != '(' && r != ')' {
				return types.EmptyJID, errors.New("invalid recipient")
			}
		}
		var digits strings.Builder
		for _, r := range value {
			if r >= '0' && r <= '9' {
				digits.WriteRune(r)
			}
		}
		if digits.Len() == 0 {
			return types.EmptyJID, errors.New("empty recipient")
		}
		value = digits.String() + "@s.whatsapp.net"
	}
	return types.ParseJID(value)
}

func (s *server) clientForToken(ctx context.Context, token string) (*runtimeInstance, *instanceRow, error) {
	row, err := s.instanceByToken(ctx, token)
	if err != nil {
		return nil, nil, err
	}
	ri, err := s.ensureClient(ctx, row)
	if err != nil {
		return nil, nil, err
	}
	ri.mu.Lock()
	client := ri.client
	ri.mu.Unlock()
	if client == nil || !client.IsLoggedIn() {
		return nil, nil, errMissingClient()
	}
	return ri, row, nil
}

func contextInfo(replyTo string, mentions []string) *waE2E.ContextInfo {
	if replyTo == "" && len(mentions) == 0 {
		return nil
	}
	ctx := &waE2E.ContextInfo{}
	if replyTo != "" {
		ctx.StanzaID = proto.String(replyTo)
	}
	if len(mentions) > 0 {
		ctx.MentionedJID = mentions
	}
	return ctx
}

func sentData(resp whatsmeow.SendResponse, msg *waE2E.Message) map[string]any {
	return map[string]any{
		"Info": map[string]any{
			"ID":        string(resp.ID),
			"Timestamp": resp.Timestamp.Format(time.RFC3339Nano),
		},
		"Message": msg,
	}
}

func (s *server) sendAndEmit(ctx context.Context, ri *runtimeInstance, row *instanceRow, to types.JID, msg *waE2E.Message) (whatsmeow.SendResponse, error) {
	ri.mu.Lock()
	client := ri.client
	ri.mu.Unlock()
	if client == nil {
		return whatsmeow.SendResponse{}, errMissingClient()
	}
	resp, err := client.SendMessage(ctx, to, msg)
	if err != nil {
		return resp, err
	}
	info := types.MessageInfo{
		MessageSource: types.MessageSource{Chat: to, Sender: *client.Store.ID, IsFromMe: true, IsGroup: to.Server == types.GroupServer},
		ID:            resp.ID,
		Timestamp:     resp.Timestamp,
		ServerID:      resp.ServerID,
	}
	s.emitEvent(row, "SendMessage", map[string]any{"Info": info, "Message": msg})
	return resp, nil
}

func writeSent(w http.ResponseWriter, resp whatsmeow.SendResponse, msg *waE2E.Message) {
	writeJSON(w, 200, map[string]any{"data": sentData(resp, msg)})
}

func (s *server) sendText(w http.ResponseWriter, r *http.Request) {
	var input struct {
		To       string   `json:"to"`
		Text     string   `json:"text"`
		ReplyTo  string   `json:"replyTo"`
		Mentions []string `json:"mentions"`
	}
	if err := decode(r, &input); err != nil || input.Text == "" {
		writeJSON(w, 400, map[string]any{"error": "to and text are required"})
		return
	}
	ri, row, err := s.clientForToken(r.Context(), r.PathValue("token"))
	if err != nil {
		writeError(w, 503, err)
		return
	}
	to, err := parseWhatsAppJID(input.To)
	if err != nil {
		writeError(w, 400, err)
		return
	}
	msg := &waE2E.Message{ExtendedTextMessage: &waE2E.ExtendedTextMessage{
		Text:        proto.String(input.Text),
		ContextInfo: contextInfo(input.ReplyTo, input.Mentions),
	}}
	resp, err := s.sendAndEmit(r.Context(), ri, row, to, msg)
	if err != nil {
		writeError(w, 502, err)
		return
	}
	writeSent(w, resp, msg)
}

func mediaType(kind string) whatsmeow.MediaType {
	switch kind {
	case "image":
		return whatsmeow.MediaImage
	case "video":
		return whatsmeow.MediaVideo
	case "audio":
		return whatsmeow.MediaAudio
	case "sticker":
		return whatsmeow.MediaImage
	default:
		return whatsmeow.MediaDocument
	}
}

func uploadedMessage(kind, mimeType, fileName, caption string, data []byte, upload whatsmeow.UploadResponse, gif, voice bool, mentions []string, replyTo string) *waE2E.Message {
	length := upload.FileLength
	ctxInfo := contextInfo(replyTo, mentions)
	switch kind {
	case "image":
		return &waE2E.Message{ImageMessage: &waE2E.ImageMessage{
			Caption: proto.String(caption), Mimetype: proto.String(mimeType),
			URL: &upload.URL, DirectPath: &upload.DirectPath, MediaKey: upload.MediaKey,
			FileEncSHA256: upload.FileEncSHA256, FileSHA256: upload.FileSHA256, FileLength: &length,
			ContextInfo: ctxInfo,
		}}
	case "video":
		return &waE2E.Message{VideoMessage: &waE2E.VideoMessage{
			Caption: proto.String(caption), Mimetype: proto.String(mimeType),
			URL: &upload.URL, DirectPath: &upload.DirectPath, MediaKey: upload.MediaKey,
			FileEncSHA256: upload.FileEncSHA256, FileSHA256: upload.FileSHA256, FileLength: &length,
			ContextInfo: ctxInfo, GifPlayback: proto.Bool(gif),
		}}
	case "audio":
		return &waE2E.Message{AudioMessage: &waE2E.AudioMessage{
			Mimetype: proto.String(mimeType),
			URL:      &upload.URL, DirectPath: &upload.DirectPath, MediaKey: upload.MediaKey,
			FileEncSHA256: upload.FileEncSHA256, FileSHA256: upload.FileSHA256, FileLength: &length,
			ContextInfo: ctxInfo, PTT: proto.Bool(voice),
		}}
	case "sticker":
		return &waE2E.Message{StickerMessage: &waE2E.StickerMessage{
			Mimetype: proto.String(mimeType),
			URL:      &upload.URL, DirectPath: &upload.DirectPath, MediaKey: upload.MediaKey,
			FileEncSHA256: upload.FileEncSHA256, FileSHA256: upload.FileSHA256, FileLength: &length,
			ContextInfo: ctxInfo,
		}}
	default:
		return &waE2E.Message{DocumentMessage: &waE2E.DocumentMessage{
			Caption: proto.String(caption), Mimetype: proto.String(mimeType), FileName: proto.String(fileName),
			URL: &upload.URL, DirectPath: &upload.DirectPath, MediaKey: upload.MediaKey,
			FileEncSHA256: upload.FileEncSHA256, FileSHA256: upload.FileSHA256, FileLength: &length,
			ContextInfo: ctxInfo,
		}}
	}
}

type fileInput struct {
	To       string
	Kind     string
	Bytes    []byte
	Reader   io.Reader
	Size     int64
	close    func() error
	MimeType string
	FileName string
	Caption  string
	ReplyTo  string
	Gif      bool
	Voice    bool
	Mentions []string
}

func localMediaPath(root, input string) (string, error) {
	if input == "" {
		return "", errors.New("media path is empty")
	}
	base, err := filepath.Abs(root)
	if err != nil {
		return "", err
	}
	if resolved, err := filepath.EvalSymlinks(base); err == nil {
		base = resolved
	}
	candidate := input
	if !filepath.IsAbs(candidate) {
		candidate = filepath.Join(base, candidate)
	}
	candidate, err = filepath.Abs(candidate)
	if err != nil {
		return "", err
	}
	resolved, err := filepath.EvalSymlinks(candidate)
	if err != nil {
		return "", err
	}
	if resolved != base && !strings.HasPrefix(resolved, base+string(filepath.Separator)) {
		return "", errors.New("media path is outside the shared files directory")
	}
	return resolved, nil
}

func parseFileInput(r *http.Request, mediaRoot string, allowMediaPath bool) (*fileInput, error) {
	contentType := r.Header.Get("content-type")
	if strings.HasPrefix(contentType, "multipart/form-data") {
		if err := r.ParseMultipartForm(128 << 20); err != nil {
			return nil, err
		}
		file, header, err := r.FormFile("file")
		if err != nil {
			return nil, fmt.Errorf("file: %w", err)
		}
		in := &fileInput{
			To: r.FormValue("to"), Kind: r.FormValue("kind"), Reader: file, Size: header.Size,
			MimeType: header.Header.Get("content-type"), FileName: header.Filename,
			Caption: r.FormValue("caption"), ReplyTo: r.FormValue("replyTo"),
			Gif: r.FormValue("gif") == "true", Voice: r.FormValue("voice") == "true",
		}
		in.close = func() error {
			_ = file.Close()
			return r.MultipartForm.RemoveAll()
		}
		in.Mentions = r.MultipartForm.Value["mentions"]
		return in, nil
	}
	var body struct {
		To        string   `json:"to"`
		Kind      string   `json:"kind"`
		Bytes     string   `json:"bytes"`
		MediaPath string   `json:"mediaPath"`
		MimeType  string   `json:"mimeType"`
		FileName  string   `json:"fileName"`
		Caption   string   `json:"caption"`
		ReplyTo   string   `json:"replyTo"`
		Gif       bool     `json:"gif"`
		Voice     bool     `json:"voice"`
		Mentions  []string `json:"mentions"`
	}
	if err := decode(r, &body); err != nil {
		return nil, err
	}
	var data []byte
	var reader io.Reader
	var size int64
	var closeInput func() error
	var err error
	if body.MediaPath != "" {
		if !allowMediaPath {
			return nil, errors.New("mediaPath requires the gateway admin key")
		}
		path, pathErr := localMediaPath(mediaRoot, body.MediaPath)
		if pathErr != nil {
			return nil, pathErr
		}
		media, err := os.Open(path)
		if err != nil {
			return nil, err
		}
		stat, err := media.Stat()
		if err != nil {
			_ = media.Close()
			return nil, err
		}
		reader = media
		size = stat.Size()
		closeInput = media.Close
		if body.FileName == "" {
			body.FileName = filepath.Base(path)
		}
		if body.MimeType == "" {
			body.MimeType = mime.TypeByExtension(filepath.Ext(path))
		}
	} else if body.Bytes != "" {
		data, err = base64.StdEncoding.DecodeString(body.Bytes)
		if err != nil {
			return nil, err
		}
		size = int64(len(data))
	}
	if body.MimeType == "" {
		body.MimeType = "application/octet-stream"
	}
	if body.FileName == "" {
		body.FileName = "file"
	}
	return &fileInput{
		To: body.To, Kind: body.Kind, Bytes: data, Reader: reader, Size: size, close: closeInput,
		MimeType: body.MimeType, FileName: body.FileName,
		Caption: body.Caption, ReplyTo: body.ReplyTo, Gif: body.Gif, Voice: body.Voice, Mentions: body.Mentions,
	}, nil
}

func (s *server) sendFileInput(ctx context.Context, token string, in *fileInput) (whatsmeow.SendResponse, *waE2E.Message, error) {
	ri, row, err := s.clientForToken(ctx, token)
	if err != nil {
		return whatsmeow.SendResponse{}, nil, err
	}
	to, err := parseWhatsAppJID(in.To)
	if err != nil {
		return whatsmeow.SendResponse{}, nil, err
	}
	if in.close != nil {
		defer in.close()
	}
	if in.Size == 0 && len(in.Bytes) == 0 {
		return whatsmeow.SendResponse{}, nil, errors.New("file is empty")
	}
	if in.Kind == "" {
		in.Kind = "document"
	}
	ri.mu.Lock()
	client := ri.client
	ri.mu.Unlock()
	reader := in.Reader
	if reader == nil {
		reader = bytes.NewReader(in.Bytes)
	}
	upload, err := client.UploadReader(ctx, reader, nil, mediaType(in.Kind))
	if err != nil {
		return whatsmeow.SendResponse{}, nil, err
	}
	msg := uploadedMessage(in.Kind, in.MimeType, in.FileName, in.Caption, in.Bytes, upload, in.Gif, in.Voice, in.Mentions, in.ReplyTo)
	resp, err := s.sendAndEmit(ctx, ri, row, to, msg)
	return resp, msg, err
}

func (s *server) sendFile(w http.ResponseWriter, r *http.Request) {
	in, err := parseFileInput(r, s.mediaRoot, s.adminRequest(r))
	if err != nil {
		writeError(w, 400, err)
		return
	}
	resp, msg, err := s.sendFileInput(r.Context(), r.PathValue("token"), in)
	if err != nil {
		writeError(w, 502, err)
		return
	}
	writeSent(w, resp, msg)
}

func stickerURLAllowed(webhook, raw string) bool {
	hook, hookErr := url.Parse(webhook)
	sticker, err := url.Parse(raw)
	if hookErr != nil || err != nil || hook.Scheme == "" || hook.Host == "" || sticker.User != nil {
		return false
	}
	if (sticker.Scheme != "http" && sticker.Scheme != "https") || sticker.Scheme != hook.Scheme || !strings.EqualFold(sticker.Host, hook.Host) {
		return false
	}
	return strings.HasPrefix(sticker.Path, "/api/webhooks/whatsapp-sticker/")
}

func stickerHTTPClient(webhook string, timeout time.Duration) *http.Client {
	return &http.Client{
		Timeout: timeout,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 5 {
				return errors.New("too many redirects")
			}
			if !stickerURLAllowed(webhook, req.URL.String()) {
				return errors.New("sticker redirect left the signed webhook origin")
			}
			return nil
		},
	}
}

func (s *server) sendSticker(w http.ResponseWriter, r *http.Request) {
	var input struct {
		To  string `json:"to"`
		URL string `json:"url"`
	}
	if err := decode(r, &input); err != nil || input.URL == "" {
		writeJSON(w, 400, map[string]any{"error": "to and url are required"})
		return
	}
	row, err := s.instanceByToken(r.Context(), r.PathValue("token"))
	if err != nil {
		writeError(w, 404, err)
		return
	}
	if !stickerURLAllowed(row.WebhookURL, input.URL) {
		writeJSON(w, 400, map[string]any{"error": "sticker url is not this instance's signed sticker webhook"})
		return
	}
	res, err := stickerHTTPClient(row.WebhookURL, 15*time.Second).Get(input.URL)
	if err != nil {
		writeError(w, 502, err)
		return
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		writeError(w, 502, fmt.Errorf("sticker fetch: HTTP %d", res.StatusCode))
		return
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	if err != nil {
		writeError(w, 502, err)
		return
	}
	mimeType := res.Header.Get("content-type")
	if mimeType == "" {
		mimeType = "image/webp"
	}
	resp, msg, err := s.sendFileInput(r.Context(), r.PathValue("token"), &fileInput{
		To: input.To, Kind: "sticker", Bytes: data, MimeType: mimeType, FileName: "sticker.webp",
	})
	if err != nil {
		writeError(w, 502, err)
		return
	}
	writeSent(w, resp, msg)
}

func (s *server) markRead(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Chat string   `json:"chat"`
		IDs  []string `json:"ids"`
	}
	if err := decode(r, &input); err != nil || input.Chat == "" || len(input.IDs) == 0 {
		writeJSON(w, 400, map[string]any{"error": "chat and ids are required"})
		return
	}
	ri, _, err := s.clientForToken(r.Context(), r.PathValue("token"))
	if err != nil {
		writeError(w, 503, err)
		return
	}
	chat, err := parseWhatsAppJID(input.Chat)
	if err != nil {
		writeError(w, 400, err)
		return
	}
	ri.mu.Lock()
	client := ri.client
	ri.mu.Unlock()
	if err := client.MarkRead(r.Context(), input.IDs, time.Now(), chat, chat); err != nil {
		writeError(w, 502, err)
		return
	}
	writeJSON(w, 200, map[string]any{"data": map[string]any{"ok": true}})
}

func (s *server) setTyping(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Chat      string `json:"chat"`
		Typing    bool   `json:"typing"`
		Recording bool   `json:"recording"`
	}
	if err := decode(r, &input); err != nil || input.Chat == "" {
		writeJSON(w, 400, map[string]any{"error": "chat is required"})
		return
	}
	ri, _, err := s.clientForToken(r.Context(), r.PathValue("token"))
	if err != nil {
		writeError(w, 503, err)
		return
	}
	chat, err := parseWhatsAppJID(input.Chat)
	if err != nil {
		writeError(w, 400, err)
		return
	}
	state := types.ChatPresencePaused
	media := types.ChatPresenceMediaText
	if input.Typing {
		state = types.ChatPresenceComposing
		if input.Recording {
			media = types.ChatPresenceMediaAudio
		}
	}
	ri.mu.Lock()
	client := ri.client
	ri.mu.Unlock()
	if err := client.SendChatPresence(r.Context(), chat, state, media); err != nil {
		writeError(w, 502, err)
		return
	}
	writeJSON(w, 200, map[string]any{"data": map[string]any{"ok": true}})
}

func (s *server) react(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Chat        string `json:"chat"`
		ID          string `json:"id"`
		FromMe      bool   `json:"fromMe"`
		Emoji       string `json:"emoji"`
		Participant string `json:"participant"`
	}
	if err := decode(r, &input); err != nil || input.Chat == "" || input.ID == "" {
		writeJSON(w, 400, map[string]any{"error": "chat and id are required"})
		return
	}
	ri, _, err := s.clientForToken(r.Context(), r.PathValue("token"))
	if err != nil {
		writeError(w, 503, err)
		return
	}
	chat, err := parseWhatsAppJID(input.Chat)
	if err != nil {
		writeError(w, 400, err)
		return
	}
	ri.mu.Lock()
	client := ri.client
	ri.mu.Unlock()
	sender := chat
	if input.FromMe && client.Store.ID != nil {
		sender = *client.Store.ID
	} else if input.Participant != "" {
		if parsed, err := parseWhatsAppJID(input.Participant); err == nil {
			sender = parsed
		}
	}
	msg := client.BuildReaction(chat, sender, input.ID, input.Emoji)
	if _, err := client.SendMessage(r.Context(), chat, msg); err != nil {
		writeError(w, 502, err)
		return
	}
	writeJSON(w, 200, map[string]any{"data": map[string]any{"ok": true}})
}

func (s *server) revoke(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Chat string `json:"chat"`
		ID   string `json:"id"`
	}
	if err := decode(r, &input); err != nil || input.Chat == "" || input.ID == "" {
		writeJSON(w, 400, map[string]any{"error": "chat and id are required"})
		return
	}
	ri, _, err := s.clientForToken(r.Context(), r.PathValue("token"))
	if err != nil {
		writeError(w, 503, err)
		return
	}
	chat, err := parseWhatsAppJID(input.Chat)
	if err != nil {
		writeError(w, 400, err)
		return
	}
	ri.mu.Lock()
	client := ri.client
	ri.mu.Unlock()
	if client.Store.ID == nil {
		writeError(w, 503, errMissingClient())
		return
	}
	msg := client.BuildRevoke(chat, *client.Store.ID, input.ID)
	if _, err := client.SendMessage(r.Context(), chat, msg); err != nil {
		writeError(w, 502, err)
		return
	}
	writeJSON(w, 200, map[string]any{"data": map[string]any{"ok": true}})
}

func (s *server) downloadMedia(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Message json.RawMessage `json:"message"`
	}
	if err := decode(r, &input); err != nil || len(input.Message) == 0 {
		writeJSON(w, 400, map[string]any{"error": "message is required"})
		return
	}
	ri, _, err := s.clientForToken(r.Context(), r.PathValue("token"))
	if err != nil {
		writeError(w, 503, err)
		return
	}
	var msg waE2E.Message
	if err := json.Unmarshal(input.Message, &msg); err != nil {
		writeError(w, 400, err)
		return
	}
	ri.mu.Lock()
	client := ri.client
	ri.mu.Unlock()
	data, err := client.DownloadAny(r.Context(), &msg)
	if err != nil {
		writeError(w, 502, err)
		return
	}
	mimeType := "application/octet-stream"
	switch {
	case msg.GetImageMessage() != nil && msg.GetImageMessage().GetMimetype() != "":
		mimeType = msg.GetImageMessage().GetMimetype()
	case msg.GetVideoMessage() != nil && msg.GetVideoMessage().GetMimetype() != "":
		mimeType = msg.GetVideoMessage().GetMimetype()
	case msg.GetAudioMessage() != nil && msg.GetAudioMessage().GetMimetype() != "":
		mimeType = msg.GetAudioMessage().GetMimetype()
	case msg.GetDocumentMessage() != nil && msg.GetDocumentMessage().GetMimetype() != "":
		mimeType = msg.GetDocumentMessage().GetMimetype()
	case msg.GetStickerMessage() != nil && msg.GetStickerMessage().GetMimetype() != "":
		mimeType = msg.GetStickerMessage().GetMimetype()
	}
	writeJSON(w, 200, map[string]any{"data": map[string]any{"mimeType": mimeType, "bytes": base64.StdEncoding.EncodeToString(data)}})
}

func (s *server) requestHistory(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Chat   string `json:"chat"`
		Before struct {
			ID     string `json:"id"`
			FromMe bool   `json:"fromMe"`
			At     string `json:"at"`
		} `json:"before"`
		Count int `json:"count"`
	}
	if err := decode(r, &input); err != nil || input.Chat == "" || input.Before.ID == "" {
		writeJSON(w, 400, map[string]any{"error": "chat and before are required"})
		return
	}
	ri, _, err := s.clientForToken(r.Context(), r.PathValue("token"))
	if err != nil {
		writeError(w, 503, err)
		return
	}
	chat, err := parseWhatsAppJID(input.Chat)
	if err != nil {
		writeError(w, 400, err)
		return
	}
	at, _ := time.Parse(time.RFC3339, input.Before.At)
	if at.IsZero() {
		at = time.Now()
	}
	info := &types.MessageInfo{
		MessageSource: types.MessageSource{Chat: chat, IsFromMe: input.Before.FromMe, IsGroup: chat.Server == types.GroupServer},
		ID:            input.Before.ID,
		Timestamp:     at,
	}
	ri.mu.Lock()
	client := ri.client
	ri.mu.Unlock()
	msg := client.BuildHistorySyncRequest(info, input.Count)
	if _, err := client.SendPeerMessage(r.Context(), msg); err != nil {
		writeError(w, 502, err)
		return
	}
	writeJSON(w, 200, map[string]any{"data": map[string]any{"ok": true}})
}

func (s *server) profilePhoto(w http.ResponseWriter, r *http.Request) {
	var input struct {
		JID string `json:"jid"`
	}
	if err := decode(r, &input); err != nil || input.JID == "" {
		writeJSON(w, 400, map[string]any{"error": "jid is required"})
		return
	}
	ri, _, err := s.clientForToken(r.Context(), r.PathValue("token"))
	if err != nil {
		writeError(w, 503, err)
		return
	}
	jid, err := parseWhatsAppJID(input.JID)
	if err != nil {
		writeError(w, 400, err)
		return
	}
	ri.mu.Lock()
	client := ri.client
	ri.mu.Unlock()
	info, err := client.GetProfilePictureInfo(r.Context(), jid, &whatsmeow.GetProfilePictureParams{Preview: true})
	if err != nil || info == nil {
		writeJSON(w, 200, map[string]any{"data": map[string]any{"url": nil}})
		return
	}
	writeJSON(w, 200, map[string]any{"data": map[string]any{"url": info.URL}})
}

func (s *server) sendPoll(w http.ResponseWriter, r *http.Request) {
	var input struct {
		To              string   `json:"to"`
		Name            string   `json:"name"`
		Options         []string `json:"options"`
		SelectableCount int      `json:"selectableCount"`
	}
	if err := decode(r, &input); err != nil || input.Name == "" || len(input.Options) < 2 {
		writeJSON(w, 400, map[string]any{"error": "name and at least two options are required"})
		return
	}
	ri, row, err := s.clientForToken(r.Context(), r.PathValue("token"))
	if err != nil {
		writeError(w, 503, err)
		return
	}
	to, err := parseWhatsAppJID(input.To)
	if err != nil {
		writeError(w, 400, err)
		return
	}
	if input.SelectableCount < 1 {
		input.SelectableCount = 1
	}
	ri.mu.Lock()
	client := ri.client
	ri.mu.Unlock()
	msg := client.BuildPollCreation(input.Name, input.Options, input.SelectableCount)
	resp, err := s.sendAndEmit(r.Context(), ri, row, to, msg)
	if err != nil {
		writeError(w, 502, err)
		return
	}
	writeSent(w, resp, msg)
}

func groupJSON(g *types.GroupInfo) map[string]any {
	participants := make([]map[string]any, 0, len(g.Participants))
	for _, p := range g.Participants {
		participants = append(participants, map[string]any{
			"jid": p.JID.String(), "lid": p.LID.String(), "isAdmin": p.IsAdmin, "isSuperAdmin": p.IsSuperAdmin,
		})
	}
	return map[string]any{"jid": g.JID.String(), "subject": g.Name, "description": g.Topic, "participants": participants}
}

func (s *server) listGroups(w http.ResponseWriter, r *http.Request) {
	ri, _, err := s.clientForToken(r.Context(), r.PathValue("token"))
	if err != nil {
		writeError(w, 503, err)
		return
	}
	ri.mu.Lock()
	client := ri.client
	ri.mu.Unlock()
	groups, err := client.GetJoinedGroups(r.Context())
	if err != nil {
		writeError(w, 502, err)
		return
	}
	out := make([]map[string]any, 0, len(groups))
	for _, group := range groups {
		out = append(out, groupJSON(group))
	}
	writeJSON(w, 200, map[string]any{"data": out})
}

func (s *server) groupInfo(w http.ResponseWriter, r *http.Request) {
	ri, _, err := s.clientForToken(r.Context(), r.PathValue("token"))
	if err != nil {
		writeError(w, 503, err)
		return
	}
	jid, err := parseWhatsAppJID(r.PathValue("jid"))
	if err != nil {
		writeError(w, 400, err)
		return
	}
	ri.mu.Lock()
	client := ri.client
	ri.mu.Unlock()
	group, err := client.GetGroupInfo(r.Context(), jid)
	if err != nil || group == nil {
		writeJSON(w, 200, map[string]any{"data": nil})
		return
	}
	writeJSON(w, 200, map[string]any{"data": groupJSON(group)})
}

func (s *server) simpleSend(w http.ResponseWriter, r *http.Request) {
	row, err := s.simpleRow(r)
	if err != nil {
		writeError(w, 404, err)
		return
	}
	var body struct {
		Recipient string `json:"recipient"`
		To        string `json:"to"`
		Text      string `json:"text"`
		AudioPath string `json:"audioPath"`
		MediaPath string `json:"mediaPath"`
	}
	if err := decode(r, &body); err != nil {
		writeError(w, 400, err)
		return
	}
	to := body.To
	if to == "" {
		to = body.Recipient
	}
	if to == "" {
		writeJSON(w, 400, map[string]any{"error": "recipient is required"})
		return
	}
	if body.Text != "" {
		msg := &waE2E.Message{ExtendedTextMessage: &waE2E.ExtendedTextMessage{Text: proto.String(body.Text)}}
		ri, row, err := s.clientForToken(r.Context(), row.Token)
		if err != nil {
			writeError(w, 503, err)
			return
		}
		jid, err := parseWhatsAppJID(to)
		if err != nil {
			writeError(w, 400, err)
			return
		}
		resp, err := s.sendAndEmit(r.Context(), ri, row, jid, msg)
		if err != nil {
			writeError(w, 502, err)
			return
		}
		writeSent(w, resp, msg)
		return
	}
	path := body.MediaPath
	if path == "" {
		path = body.AudioPath
	}
	if path == "" {
		writeJSON(w, 400, map[string]any{"error": "text or mediaPath is required"})
		return
	}
	if !s.adminRequest(r) {
		writeError(w, 403, errors.New("mediaPath requires the gateway admin key"))
		return
	}
	localPath, err := localMediaPath(s.mediaRoot, path)
	if err != nil {
		writeError(w, 400, err)
		return
	}
	media, err := os.Open(localPath)
	if err != nil {
		writeError(w, 400, err)
		return
	}
	stat, err := media.Stat()
	if err != nil {
		_ = media.Close()
		writeError(w, 400, err)
		return
	}
	mimeType := mime.TypeByExtension(filepath.Ext(localPath))
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}
	kind := "document"
	if strings.HasPrefix(mimeType, "image/") {
		kind = "image"
	} else if strings.HasPrefix(mimeType, "video/") {
		kind = "video"
	} else if strings.HasPrefix(mimeType, "audio/") || body.AudioPath != "" {
		kind = "audio"
	}
	resp, msg, err := s.sendFileInput(r.Context(), row.Token, &fileInput{
		To: to, Kind: kind, Reader: media, Size: stat.Size(), close: media.Close, MimeType: mimeType, FileName: filepath.Base(localPath), Voice: body.AudioPath != "",
	})
	if err != nil {
		writeError(w, 502, err)
		return
	}
	writeSent(w, resp, msg)
}
