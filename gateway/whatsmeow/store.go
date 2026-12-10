package main

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

var errNotFound = errors.New("instance not found")

func scanInstance(row interface{ Scan(...any) error }) (*instanceRow, error) {
	var r instanceRow
	err := row.Scan(&r.ID, &r.Token, &r.Name, &r.WebhookURL, &r.Status, &r.QRCode, &r.QRAt, &r.DeviceJID, &r.Phone, &r.PushName)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errNotFound
	}
	if err != nil {
		return nil, err
	}
	return &r, nil
}

const instanceColumns = `id, token, name, webhook_url, status, qr_code, qr_at, device_jid, phone, push_name`

func (s *server) instanceByToken(ctx context.Context, token string) (*instanceRow, error) {
	return scanInstance(s.db.QueryRowContext(ctx, `SELECT `+instanceColumns+` FROM gateway_instances WHERE token=?`, token))
}

func (s *server) instanceByID(ctx context.Context, id string) (*instanceRow, error) {
	return scanInstance(s.db.QueryRowContext(ctx, `SELECT `+instanceColumns+` FROM gateway_instances WHERE id=?`, id))
}

func (s *server) firstInstance(ctx context.Context) (*instanceRow, error) {
	return scanInstance(s.db.QueryRowContext(ctx, `SELECT `+instanceColumns+` FROM gateway_instances ORDER BY created_at LIMIT 1`))
}

func (s *server) insertInstance(ctx context.Context, row *instanceRow) error {
	now := time.Now().Unix()
	_, err := s.db.ExecContext(ctx, `INSERT INTO gateway_instances
		(id, token, name, webhook_url, status, created_at, updated_at) VALUES (?, ?, ?, '', 'disconnected', ?, ?)`,
		row.ID, row.Token, row.Name, now, now)
	return err
}

func (s *server) updateInstance(ctx context.Context, row *instanceRow) error {
	_, err := s.db.ExecContext(ctx, `UPDATE gateway_instances SET
		webhook_url=?, status=?, qr_code=?, qr_at=?, device_jid=?, phone=?, push_name=?, updated_at=? WHERE id=?`,
		row.WebhookURL, row.Status, row.QRCode, row.QRAt, row.DeviceJID, row.Phone, row.PushName, time.Now().Unix(), row.ID)
	return err
}

func (s *server) updateWebhook(ctx context.Context, id, webhook string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE gateway_instances SET webhook_url=?, updated_at=? WHERE id=?`, webhook, time.Now().Unix(), id)
	return err
}

func (s *server) deleteInstanceRow(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM gateway_instances WHERE id=?`, id)
	return err
}

func (s *server) listInstances(ctx context.Context) ([]*instanceRow, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+instanceColumns+` FROM gateway_instances ORDER BY created_at`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*instanceRow
	for rows.Next() {
		row, err := scanInstance(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, row)
	}
	return out, rows.Err()
}
