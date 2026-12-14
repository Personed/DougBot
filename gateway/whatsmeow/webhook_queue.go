package main

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"
)

const (
	webhookStatusPending     = "PENDING"
	webhookStatusDelivered   = "DELIVERED"
	webhookStatusFailed      = "FAILED"
	webhookMaxAttempts       = 12
	webhookDeliveredLifetime = 24 * time.Hour
)

type queuedWebhook struct {
	id       int64
	event    string
	url      string
	body     []byte
	attempts int
}

func (s *server) startWebhookQueue() {
	s.queueMu.Lock()
	if s.queueStarted {
		s.queueMu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.queueCancel = cancel
	s.webhookWake = make(chan struct{}, 1)
	s.webhookDone = make(chan struct{})
	s.queueStarted = true
	s.queueMu.Unlock()
	go s.webhookQueueLoop(ctx)
}

func (s *server) stopWebhookQueue() {
	s.queueMu.Lock()
	if !s.queueStarted {
		s.queueMu.Unlock()
		return
	}
	cancel := s.queueCancel
	done := s.webhookDone
	s.queueMu.Unlock()
	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		s.log.Warnf("webhook queue stop timed out")
	}
}

func (s *server) signalWebhookQueue() {
	s.startWebhookQueue()
	select {
	case s.webhookWake <- struct{}{}:
	default:
	}
}

func webhookBackoff(failures int) time.Duration {
	delay := 250 * time.Millisecond
	for i := 0; i < failures; i++ {
		delay *= 2
		if delay >= 5*time.Minute {
			return 5 * time.Minute
		}
	}
	return delay
}

func (s *server) enqueueWebhook(instanceID, event, url string, body []byte) error {
	now := time.Now().UnixMilli()
	_, err := s.db.Exec(
		`INSERT INTO messages_queue
		 (instance_id, event, url, body, status, attempts, next_attempt_at, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
		instanceID,
		event,
		url,
		body,
		webhookStatusPending,
		now,
		now,
		now,
	)
	return err
}

func (s *server) nextDueWebhook(now time.Time) (queuedWebhook, bool, error) {
	var row queuedWebhook
	err := s.db.QueryRow(
		`SELECT id, event, url, body, attempts FROM messages_queue
		 WHERE status = ? AND next_attempt_at <= ? ORDER BY id LIMIT 1`,
		webhookStatusPending,
		now.UnixMilli(),
	).Scan(&row.id, &row.event, &row.url, &row.body, &row.attempts)
	if errors.Is(err, sql.ErrNoRows) {
		return row, false, nil
	}
	if err != nil {
		return row, false, err
	}
	return row, true, nil
}

func (s *server) nextWebhookWakeAt() (time.Time, error) {
	var at int64
	err := s.db.QueryRow(
		`SELECT COALESCE(MIN(next_attempt_at), 0) FROM messages_queue WHERE status = ?`,
		webhookStatusPending,
	).Scan(&at)
	if err != nil || at == 0 {
		return time.Time{}, err
	}
	return time.UnixMilli(at), nil
}

func (s *server) webhookQueueLoop(ctx context.Context) {
	defer close(s.webhookDone)
	for {
		select {
		case <-ctx.Done():
			return
		default:
		}
		row, found, err := s.nextDueWebhook(time.Now())
		if err != nil {
			s.log.Warnf("webhook queue read: %v", err)
		} else if found {
			s.deliverQueuedWebhook(ctx, row)
			continue
		}

		delay := time.Hour
		if next, err := s.nextWebhookWakeAt(); err == nil && !next.IsZero() {
			delay = time.Until(next)
			if delay < 10*time.Millisecond {
				delay = 10 * time.Millisecond
			}
		}
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-s.webhookWake:
			timer.Stop()
		case <-timer.C:
		}
	}
}

func (s *server) deliverQueuedWebhook(ctx context.Context, row queuedWebhook) {
	err := s.postWebhookOnce(ctx, row.url, row.body)
	now := time.Now()
	if err == nil {
		_, updateErr := s.db.Exec(
			`UPDATE messages_queue SET status = ?, updated_at = ?, delivered_at = ?, last_error = '' WHERE id = ?`,
			webhookStatusDelivered,
			now.UnixMilli(),
			now.UnixMilli(),
			row.id,
		)
		if updateErr != nil {
			s.log.Warnf("webhook %s delivered but not marked: %v", row.event, updateErr)
		}
		if _, pruneErr := s.db.Exec(
			`DELETE FROM messages_queue WHERE status = ? AND delivered_at < ?`,
			webhookStatusDelivered,
			now.Add(-webhookDeliveredLifetime).UnixMilli(),
		); pruneErr != nil {
			s.log.Warnf("delivered webhook prune: %v", pruneErr)
		}
		return
	}

	attempts := row.attempts + 1
	if attempts >= webhookMaxAttempts {
		_, updateErr := s.db.Exec(
			`UPDATE messages_queue SET status = ?, attempts = ?, updated_at = ?, last_error = ? WHERE id = ?`,
			webhookStatusFailed,
			attempts,
			now.UnixMilli(),
			err.Error(),
			row.id,
		)
		if updateErr != nil {
			s.log.Warnf("webhook %s dead-letter not marked: %v", row.event, updateErr)
		}
		s.log.Errorf("webhook %s dead-letter after %d attempts: %s: %v", row.event, attempts, webhookOrigin(row.url), err)
		return
	}

	next := now.Add(webhookBackoff(row.attempts)).UnixMilli()
	_, updateErr := s.db.Exec(
		`UPDATE messages_queue SET attempts = ?, next_attempt_at = ?, updated_at = ?, last_error = ? WHERE id = ?`,
		attempts,
		next,
		now.UnixMilli(),
		err.Error(),
		row.id,
	)
	if updateErr != nil {
		s.log.Warnf("webhook %s retry not saved: %v", row.event, updateErr)
	}
}

func (s *server) postWebhookOnce(ctx context.Context, url string, body []byte) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("content-type", "application/json")
	req.Header.Set("authorization", webhookAuthorization(s.adminKey))
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return err
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1024))
	_ = resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("webhook status %d", resp.StatusCode)
	}
	return nil
}
