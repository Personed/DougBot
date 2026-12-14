package main

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"database/sql/driver"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"sync"
	"time"

	"modernc.org/sqlite"
)

const encryptedSQLiteDriver = "sqlite+talos-encrypted"
const encryptedValueVersion = "v1"

var encryptedDriverKey struct {
	once sync.Once
	key  []byte
	err  error
}

// Sensitive whatsmeow payloads. Lookup keys stay plaintext because AES-GCM is randomized; key material and message
// plaintext are encrypted and bound to their table and column as AES-GCM associated data.
var encryptedWhatsmeowColumns = map[string]map[string]bool{
	"whatsmeow_device": {
		"noise_key": true, "identity_key": true, "signed_pre_key": true, "signed_pre_key_sig": true,
		"adv_key": true, "adv_details": true, "adv_account_sig": true, "adv_account_sig_key": true, "adv_device_sig": true,
	},
	"whatsmeow_identity_keys":       {"identity": true},
	"whatsmeow_pre_keys":            {"key": true},
	"whatsmeow_sessions":            {"session": true},
	"whatsmeow_sender_keys":         {"sender_key": true},
	"whatsmeow_app_state_sync_keys": {"key_data": true, "fingerprint": true},
	"whatsmeow_message_secrets":     {"key": true},
	"whatsmeow_privacy_tokens":      {"token": true},
	"whatsmeow_nct_salt":            {"salt": true},
	"whatsmeow_event_buffer":        {"plaintext": true},
	"whatsmeow_retry_buffer":        {"plaintext": true},
}

func sensitiveColumn(table, column string) bool {
	return encryptedWhatsmeowColumns[strings.ToLower(table)][strings.ToLower(column)]
}

func columnAAD(table, column string) []byte {
	return []byte("whatsmeow|" + strings.ToLower(table) + "|" + strings.ToLower(column))
}

func encryptStoreBytes(key, plaintext []byte, table, column string) (string, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	iv := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(iv); err != nil {
		return "", err
	}
	sealed := gcm.Seal(nil, iv, plaintext, columnAAD(table, column))
	ciphertext, tag := sealed[:len(sealed)-gcm.Overhead()], sealed[len(sealed)-gcm.Overhead():]
	enc := base64.RawURLEncoding
	return encryptedValueVersion + "." + enc.EncodeToString(iv) + "." + enc.EncodeToString(ciphertext) + "." + enc.EncodeToString(tag), nil
}

func decryptStoreText(key []byte, encrypted, table, column string) ([]byte, error) {
	parts := strings.Split(encrypted, ".")
	if len(parts) != 4 || parts[0] != encryptedValueVersion {
		return nil, errors.New("unsupported encrypted whatsmeow value")
	}
	enc := base64.RawURLEncoding
	iv, err := enc.DecodeString(parts[1])
	if err != nil {
		return nil, err
	}
	ciphertext, err := enc.DecodeString(parts[2])
	if err != nil {
		return nil, err
	}
	tag, err := enc.DecodeString(parts[3])
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return gcm.Open(nil, iv, append(ciphertext, tag...), columnAAD(table, column))
}

func encryptedText(value string) bool {
	return strings.HasPrefix(value, encryptedValueVersion+".")
}

func storeKeyFromSecret(secret string) ([]byte, error) {
	if len(secret) < 32 {
		return nil, errors.New("WhatsApp store secret must be at least 32 characters")
	}
	key, err := hkdf.Key(sha256.New, []byte(secret), []byte("agentes.chat"), "agentes.chat/whatsapp-store/v1", 32)
	if err != nil {
		return nil, err
	}
	return key, nil
}

func whatsappStoreKey() ([]byte, error) {
	if encoded := strings.TrimSpace(osGetenv("WHATSAPP_STORE_KEY")); encoded != "" {
		key, err := hex.DecodeString(encoded)
		if err != nil || len(key) != 32 {
			return nil, errors.New("WHATSAPP_STORE_KEY must be 32 bytes as hex")
		}
		return key, nil
	}
	for _, name := range []string{"TALOS_SECRET", "AGENTES_SECRET", "DOUGBOT_SECRET"} {
		if secret := osGetenv(name); secret != "" {
			return storeKeyFromSecret(secret)
		}
	}
	// Older compose installs only gave the gateway its admin key. Deriving a purpose-specific key still keeps the
	// webhook credential out of the encryption path directly; new deployments should pass a TALOS_SECRET-derived key.
	if secret := osGetenv("WHATSAPP_GATEWAY_KEY"); secret != "" {
		key, err := hkdf.Key(sha256.New, []byte(secret), []byte("agentes.chat"), "agentes.chat/whatsapp-store-fallback/v1", 32)
		if err != nil {
			return nil, err
		}
		return key, nil
	}
	return nil, errors.New("set TALOS_SECRET or WHATSAPP_STORE_KEY for WhatsApp credential encryption")
}

// osGetenv is a variable so tests can control the key source without changing the process environment shared by
// parallel tests.
var osGetenv = func(key string) string { return getenv(key, "") }

func registerEncryptedSQLite(key []byte) (string, error) {
	encryptedDriverKey.once.Do(func() {
		encryptedDriverKey.key = append([]byte(nil), key...)
		sql.Register(encryptedSQLiteDriver, &encryptedSQLiteDriverImpl{inner: &sqlite.Driver{}, key: encryptedDriverKey.key})
	})
	if encryptedDriverKey.err != nil {
		return "", encryptedDriverKey.err
	}
	if !bytes.Equal(encryptedDriverKey.key, key) {
		return "", errors.New("WhatsApp store encryption key changed during this process")
	}
	return encryptedSQLiteDriver, nil
}

type encryptedSQLiteDriverImpl struct {
	inner driver.Driver
	key   []byte
}

func (d *encryptedSQLiteDriverImpl) Open(name string) (driver.Conn, error) {
	conn, err := d.inner.Open(name)
	if err != nil {
		return nil, err
	}
	return &encryptedSQLiteConn{conn: conn, key: d.key}, nil
}

type encryptedSQLiteConn struct {
	conn driver.Conn
	key  []byte
}

func (c *encryptedSQLiteConn) Prepare(query string) (driver.Stmt, error) {
	stmt, err := c.conn.Prepare(query)
	if err != nil {
		return nil, err
	}
	return &encryptedSQLiteStmt{stmt: stmt, query: query, key: c.key}, nil
}

func (c *encryptedSQLiteConn) Close() error { return c.conn.Close() }
func (c *encryptedSQLiteConn) Begin() (driver.Tx, error) {
	return c.conn.Begin()
}

func (c *encryptedSQLiteConn) PrepareContext(ctx context.Context, query string) (driver.Stmt, error) {
	if preparer, ok := c.conn.(driver.ConnPrepareContext); ok {
		stmt, err := preparer.PrepareContext(ctx, query)
		if err != nil {
			return nil, err
		}
		return &encryptedSQLiteStmt{stmt: stmt, query: query, key: c.key}, nil
	}
	return c.Prepare(query)
}

func (c *encryptedSQLiteConn) BeginTx(ctx context.Context, opts driver.TxOptions) (driver.Tx, error) {
	if beginner, ok := c.conn.(driver.ConnBeginTx); ok {
		return beginner.BeginTx(ctx, opts)
	}
	return c.conn.Begin()
}

func (c *encryptedSQLiteConn) Ping(ctx context.Context) error {
	if pinger, ok := c.conn.(driver.Pinger); ok {
		return pinger.Ping(ctx)
	}
	return nil
}

func (c *encryptedSQLiteConn) ResetSession(ctx context.Context) error {
	if resetter, ok := c.conn.(driver.SessionResetter); ok {
		return resetter.ResetSession(ctx)
	}
	return nil
}

func (c *encryptedSQLiteConn) IsValid() bool {
	if validator, ok := c.conn.(driver.Validator); ok {
		return validator.IsValid()
	}
	return true
}

func (c *encryptedSQLiteConn) ExecContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Result, error) {
	encrypted, err := encryptNamedValues(query, args, c.key)
	if err != nil {
		return nil, err
	}
	if execer, ok := c.conn.(driver.ExecerContext); ok {
		return execer.ExecContext(ctx, query, encrypted)
	}
	stmt, err := c.PrepareContext(ctx, query)
	if err != nil {
		return nil, err
	}
	defer stmt.Close()
	return stmt.(driver.StmtExecContext).ExecContext(ctx, encrypted)
}

func (c *encryptedSQLiteConn) QueryContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	encrypted, err := encryptNamedValues(query, args, c.key)
	if err != nil {
		return nil, err
	}
	var rows driver.Rows
	if queryer, ok := c.conn.(driver.QueryerContext); ok {
		rows, err = queryer.QueryContext(ctx, query, encrypted)
	} else {
		var stmt driver.Stmt
		stmt, err = c.PrepareContext(ctx, query)
		if err == nil {
			defer stmt.Close()
			rows, err = stmt.(driver.StmtQueryContext).QueryContext(ctx, encrypted)
		}
	}
	if err != nil {
		return nil, err
	}
	return &encryptedSQLiteRows{Rows: rows, key: c.key, table: tableOfQuery(query)}, nil
}

func (c *encryptedSQLiteConn) CheckNamedValue(value *driver.NamedValue) error {
	if checker, ok := c.conn.(driver.NamedValueChecker); ok {
		return checker.CheckNamedValue(value)
	}
	return driver.ErrSkip
}

type encryptedSQLiteStmt struct {
	stmt  driver.Stmt
	query string
	key   []byte
}

func (s *encryptedSQLiteStmt) Close() error  { return s.stmt.Close() }
func (s *encryptedSQLiteStmt) NumInput() int { return s.stmt.NumInput() }

func namedToValues(args []driver.NamedValue) []driver.Value {
	values := make([]driver.Value, len(args))
	for i, arg := range args {
		values[i] = arg.Value
	}
	return values
}

func (s *encryptedSQLiteStmt) Exec(args []driver.Value) (driver.Result, error) {
	named := make([]driver.NamedValue, len(args))
	for i, value := range args {
		named[i] = driver.NamedValue{Ordinal: i + 1, Value: value}
	}
	encrypted, err := encryptNamedValues(s.query, named, s.key)
	if err != nil {
		return nil, err
	}
	return s.stmt.Exec(namedToValues(encrypted))
}

func (s *encryptedSQLiteStmt) Query(args []driver.Value) (driver.Rows, error) {
	named := make([]driver.NamedValue, len(args))
	for i, value := range args {
		named[i] = driver.NamedValue{Ordinal: i + 1, Value: value}
	}
	encrypted, err := encryptNamedValues(s.query, named, s.key)
	if err != nil {
		return nil, err
	}
	rows, err := s.stmt.Query(namedToValues(encrypted))
	if err != nil {
		return nil, err
	}
	return &encryptedSQLiteRows{Rows: rows, key: s.key, table: tableOfQuery(s.query)}, nil
}

func (s *encryptedSQLiteStmt) ExecContext(ctx context.Context, args []driver.NamedValue) (driver.Result, error) {
	encrypted, err := encryptNamedValues(s.query, args, s.key)
	if err != nil {
		return nil, err
	}
	if execer, ok := s.stmt.(driver.StmtExecContext); ok {
		return execer.ExecContext(ctx, encrypted)
	}
	return s.Exec(namedToValues(encrypted))
}

func (s *encryptedSQLiteStmt) QueryContext(ctx context.Context, args []driver.NamedValue) (driver.Rows, error) {
	encrypted, err := encryptNamedValues(s.query, args, s.key)
	if err != nil {
		return nil, err
	}
	var rows driver.Rows
	if queryer, ok := s.stmt.(driver.StmtQueryContext); ok {
		rows, err = queryer.QueryContext(ctx, encrypted)
	} else {
		rows, err = s.stmt.Query(namedToValues(encrypted))
	}
	if err != nil {
		return nil, err
	}
	return &encryptedSQLiteRows{Rows: rows, key: s.key, table: tableOfQuery(s.query)}, nil
}

type encryptedSQLiteRows struct {
	driver.Rows
	key     []byte
	table   string
	columns []string
}

func (r *encryptedSQLiteRows) Columns() []string {
	if r.columns == nil {
		r.columns = r.Rows.Columns()
	}
	return append([]string(nil), r.columns...)
}

func (r *encryptedSQLiteRows) Next(dest []driver.Value) error {
	if err := r.Rows.Next(dest); err != nil {
		return err
	}
	if r.table == "" {
		return nil
	}
	columns := r.Columns()
	for i, value := range dest {
		if i >= len(columns) || !sensitiveColumn(r.table, columns[i]) {
			continue
		}
		var text string
		switch typed := value.(type) {
		case string:
			text = typed
		case []byte:
			text = string(typed)
		default:
			continue
		}
		if !encryptedText(text) {
			// Rows written before encryption was enabled stay readable; startup migration seals them immediately.
			continue
		}
		plain, err := decryptStoreText(r.key, text, r.table, columns[i])
		if err != nil {
			return fmt.Errorf("decrypt whatsmeow %s.%s: %w", r.table, columns[i], err)
		}
		dest[i] = plain
	}
	return nil
}

var insertTableRe = regexp.MustCompile(`(?is)\binsert\s+into\s+(whatsmeow_[a-z0-9_]+)\s*\(([^)]*)\)`)
var valuesRe = regexp.MustCompile(`(?is)\bvalues\b`)
var queryTableRe = regexp.MustCompile(`(?is)\b(?:from|into|update)\s+(whatsmeow_[a-z0-9_]+)\b`)
var updateTableRe = regexp.MustCompile(`(?is)^\s*update\s+(whatsmeow_[a-z0-9_]+)\s+set\s+`)
var assignmentRe = regexp.MustCompile(`(?is)([a-z_][a-z0-9_]*)\s*=\s*(\$[0-9]+|\?)`)

func tableOfQuery(query string) string {
	match := queryTableRe.FindStringSubmatch(query)
	if len(match) != 2 {
		return ""
	}
	return strings.ToLower(match[1])
}

func plaintextBytes(value driver.Value) ([]byte, bool) {
	switch typed := value.(type) {
	case nil:
		return nil, false
	case []byte:
		return typed, true
	case string:
		return []byte(typed), true
	default:
		return nil, false
	}
}

func encryptArgument(value driver.Value, table, column string, key []byte) (driver.Value, error) {
	if value == nil {
		return nil, nil
	}
	if text, ok := value.(string); ok && encryptedText(text) {
		return value, nil
	}
	plain, ok := plaintextBytes(value)
	if !ok {
		return nil, fmt.Errorf("unsupported whatsmeow encrypted column type %T", value)
	}
	return encryptStoreBytes(key, plain, table, column)
}

func encryptNamedValues(query string, args []driver.NamedValue, key []byte) ([]driver.NamedValue, error) {
	table := ""
	positions := map[int]string{}
	if match := insertTableRe.FindStringSubmatch(query); len(match) == 3 && valuesRe.MatchString(query) {
		table = strings.ToLower(match[1])
		columns := strings.Split(match[2], ",")
		for i, column := range columns {
			column = strings.TrimSpace(strings.Trim(column, `"'`+"`"))
			if sensitiveColumn(table, column) {
				positions[i] = column
			}
		}
	} else if match := updateTableRe.FindStringSubmatch(query); len(match) == 2 {
		table = strings.ToLower(match[1])
		setStart := updateTableRe.FindStringIndex(query)[1]
		setPart := query[setStart:]
		if where := strings.Index(strings.ToLower(setPart), " where "); where >= 0 {
			setPart = setPart[:where]
		}
		anonymous := 0
		for _, assignment := range assignmentRe.FindAllStringSubmatch(setPart, -1) {
			column := strings.ToLower(assignment[1])
			if !sensitiveColumn(table, column) {
				if assignment[2] == "?" {
					anonymous++
				}
				continue
			}
			if assignment[2] == "?" {
				positions[anonymous] = column
				anonymous++
			} else {
				var ordinal int
				if _, err := fmt.Sscanf(assignment[2][1:], "%d", &ordinal); err == nil && ordinal > 0 {
					positions[ordinal-1] = column
				}
			}
		}
	}
	if len(positions) == 0 {
		return args, nil
	}
	out := append([]driver.NamedValue(nil), args...)
	for position, column := range positions {
		if position >= len(out) {
			continue
		}
		encrypted, err := encryptArgument(out[position].Value, table, column, key)
		if err != nil {
			return nil, err
		}
		out[position].Value = encrypted
	}
	return out, nil
}

// openWhatsappStore opens the session store through the encrypting driver. The application tables in the gateway use
// the ordinary driver; only whatsmeow's cryptographic/session payload columns pass through this one.
func openWhatsappStoreDB(dbPath string, key []byte) (*sql.DB, error) {
	driverName, err := registerEncryptedSQLite(key)
	if err != nil {
		return nil, err
	}
	db, err := sql.Open(driverName, "file:"+dbPath+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	return db, nil
}

func tableExists(ctx context.Context, db *sql.DB, table string) (bool, error) {
	var name string
	err := db.QueryRowContext(ctx, `SELECT name FROM sqlite_master WHERE type='table' AND name=?`, table).Scan(&name)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

func tableSQL(ctx context.Context, db *sql.DB, table string) (string, error) {
	var ddl string
	err := db.QueryRowContext(ctx, `SELECT sql FROM sqlite_master WHERE type='table' AND name=?`, table).Scan(&ddl)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return ddl, err
}

func rebuildTable(ctx context.Context, tx *sql.Tx, table, create string) error {
	newTable := table + "_encrypted_new"
	if _, err := tx.ExecContext(ctx, `DROP TABLE IF EXISTS `+newTable); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, create); err != nil {
		return err
	}
	columnsRows, err := tx.QueryContext(ctx, `PRAGMA table_info(`+table+`)`)
	if err != nil {
		return err
	}
	defer func() { _ = columnsRows.Close() }()
	var columns []string
	for columnsRows.Next() {
		var cid int
		var name, typ string
		var notNull int
		var defaultValue any
		var pk int
		if err := columnsRows.Scan(&cid, &name, &typ, &notNull, &defaultValue, &pk); err != nil {
			return err
		}
		columns = append(columns, `"`+strings.ReplaceAll(name, `"`, `""`)+`"`)
	}
	if err := columnsRows.Err(); err != nil {
		return err
	}
	if err := columnsRows.Close(); err != nil {
		return err
	}
	joined := strings.Join(columns, ", ")
	if _, err := tx.ExecContext(ctx, `INSERT INTO `+newTable+` (`+joined+`) SELECT `+joined+` FROM `+table); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DROP TABLE `+table); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `ALTER TABLE `+newTable+` RENAME TO `+table)
	return err
}

const deviceTableNoLengthChecks = `CREATE TABLE whatsmeow_device_encrypted_new (
	jid TEXT PRIMARY KEY,
	lid TEXT,
	facebook_uuid uuid,
	registration_id BIGINT NOT NULL CHECK ( registration_id >= 0 AND registration_id < 4294967296 ),
	noise_key bytea NOT NULL,
	identity_key bytea NOT NULL,
	signed_pre_key bytea NOT NULL,
	signed_pre_key_id INTEGER NOT NULL CHECK ( signed_pre_key_id >= 0 AND signed_pre_key_id < 16777216 ),
	signed_pre_key_sig bytea NOT NULL,
	adv_key bytea NOT NULL,
	adv_details bytea NOT NULL,
	adv_account_sig bytea NOT NULL,
	adv_account_sig_key bytea NOT NULL,
	adv_device_sig bytea NOT NULL,
	platform TEXT NOT NULL DEFAULT '',
	business_name TEXT NOT NULL DEFAULT '',
	push_name TEXT NOT NULL DEFAULT '',
	lid_migration_ts BIGINT NOT NULL DEFAULT 0,
	companion_meta_nonce TEXT NOT NULL DEFAULT ''
)`

const identityKeysTableNoLengthChecks = `CREATE TABLE whatsmeow_identity_keys_encrypted_new (
	our_jid TEXT,
	their_id TEXT,
	identity bytea NOT NULL,
	PRIMARY KEY (our_jid, their_id),
	FOREIGN KEY (our_jid) REFERENCES whatsmeow_device(jid) ON DELETE CASCADE ON UPDATE CASCADE
)`

const preKeysTableNoLengthChecks = `CREATE TABLE whatsmeow_pre_keys_encrypted_new (
	jid TEXT,
	key_id INTEGER CHECK ( key_id >= 0 AND key_id < 16777216 ),
	key bytea NOT NULL,
	uploaded BOOLEAN NOT NULL,
	PRIMARY KEY (jid, key_id),
	FOREIGN KEY (jid) REFERENCES whatsmeow_device(jid) ON DELETE CASCADE ON UPDATE CASCADE
)`

func whatsappStoreDatabaseFile(ctx context.Context, db *sql.DB) (string, error) {
	rows, err := db.QueryContext(ctx, `PRAGMA database_list`)
	if err != nil {
		return "", err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var seq int
		var name, file string
		if err := rows.Scan(&seq, &name, &file); err != nil {
			return "", err
		}
		if name == "main" && file != "" {
			return file, rows.Err()
		}
	}
	if err := rows.Err(); err != nil {
		return "", err
	}
	return "", errors.New("WhatsApp store has no main database file")
}

// migrateWhatsappStoreEncryption widens the fixed-length key columns and seals every plaintext sensitive payload.
// SQLite cannot alter CHECK constraints in place, so the three constrained tables are rebuilt inside one transaction.
// Payload sealing reads the database through the ordinary driver: the encrypting driver transparently decrypts
// sealed rows, which would make a partially interrupted migration impossible to resume. Plaintext whatsmeow values
// are blobs while sealed values are text, so committed batches are skipped on the next boot.
func migrateWhatsappStoreEncryption(ctx context.Context, db *sql.DB, key []byte) error {
	if _, err := db.ExecContext(ctx, `PRAGMA foreign_keys=OFF`); err != nil {
		return fmt.Errorf("disable foreign keys for WhatsApp encryption migration: %w", err)
	}
	defer func() { _, _ = db.Exec(`PRAGMA foreign_keys=ON`) }()

	rebuilds := []struct {
		table  string
		marker string
		create string
		needed bool
	}{
		{table: "whatsmeow_device", marker: "length(noise_key)", create: deviceTableNoLengthChecks},
		{table: "whatsmeow_identity_keys", marker: "length(identity)", create: identityKeysTableNoLengthChecks},
		{table: "whatsmeow_pre_keys", marker: "length(key)", create: preKeysTableNoLengthChecks},
	}
	for i := range rebuilds {
		exists, err := tableExists(ctx, db, rebuilds[i].table)
		if err != nil {
			return err
		}
		if !exists {
			continue
		}
		ddl, err := tableSQL(ctx, db, rebuilds[i].table)
		if err != nil {
			return err
		}
		compactDDL := strings.ToLower(strings.ReplaceAll(ddl, " ", ""))
		rebuilds[i].needed = strings.Contains(compactDDL, strings.ReplaceAll(rebuilds[i].marker, " ", ""))
	}

	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS whatsmeow_store_encryption_meta (
		version INTEGER PRIMARY KEY,
		migrated_at BIGINT NOT NULL
	)`); err != nil {
		_ = tx.Rollback()
		return err
	}
	for _, item := range rebuilds {
		if !item.needed {
			continue
		}
		if err := rebuildTable(ctx, tx, item.table, item.create); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("rebuild %s for encryption: %w", item.table, err)
		}
	}
	var migratedVersion int
	migratedErr := tx.QueryRowContext(ctx, `SELECT version FROM whatsmeow_store_encryption_meta WHERE version=1`).Scan(&migratedVersion)
	if migratedErr != nil && !errors.Is(migratedErr, sql.ErrNoRows) {
		_ = tx.Rollback()
		return migratedErr
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if migratedErr == nil {
		return nil
	}

	databaseFile, err := whatsappStoreDatabaseFile(ctx, db)
	if err != nil {
		return fmt.Errorf("find WhatsApp store file for encryption: %w", err)
	}
	raw, err := sql.Open("sqlite", "file:"+databaseFile+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)")
	if err != nil {
		return fmt.Errorf("open raw WhatsApp store for encryption: %w", err)
	}
	defer func() { _ = raw.Close() }()
	raw.SetMaxOpenConns(1)

	for table, columns := range encryptedWhatsmeowColumns {
		exists, err := tableExists(ctx, db, table)
		if err != nil {
			return err
		}
		if !exists {
			continue
		}
		for column := range columns {
			// Rowid pagination avoids re-reading every sealed row after each committed batch. On a large first boot
			// this keeps the migration roughly linear instead of quadratic, which matters under small Vertra instances.
			lastRowID := int64(0)
			for {
				rows, err := raw.QueryContext(ctx, `SELECT rowid, "`+column+`" FROM `+table+` WHERE rowid > ? AND "`+column+`" IS NOT NULL AND typeof("`+column+`") <> 'text' ORDER BY rowid LIMIT 128`, lastRowID)
				if err != nil {
					return fmt.Errorf("read %s.%s for encryption: %w", table, column, err)
				}
				type pendingRow struct {
					rowid int64
					plain []byte
				}
				var pending []pendingRow
				for rows.Next() {
					var rowid int64
					var plain []byte
					if err := rows.Scan(&rowid, &plain); err != nil {
						rows.Close()
						return err
					}
					pending = append(pending, pendingRow{rowid: rowid, plain: plain})
				}
				if err := rows.Err(); err != nil {
					rows.Close()
					return err
				}
				if err := rows.Close(); err != nil {
					return err
				}
				if len(pending) == 0 {
					break
				}
				lastRowID = pending[len(pending)-1].rowid

				tx, err := raw.BeginTx(ctx, nil)
				if err != nil {
					return fmt.Errorf("begin %s.%s encryption batch: %w", table, column, err)
				}
				for _, row := range pending {
					sealed, err := encryptStoreBytes(key, row.plain, table, column)
					if err != nil {
						_ = tx.Rollback()
						return fmt.Errorf("seal %s.%s: %w", table, column, err)
					}
					if _, err := tx.ExecContext(ctx, `UPDATE `+table+` SET `+column+`=? WHERE rowid=?`, sealed, row.rowid); err != nil {
						_ = tx.Rollback()
						return fmt.Errorf("encrypt %s.%s: %w", table, column, err)
					}
				}
				if err := tx.Commit(); err != nil {
					return fmt.Errorf("commit %s.%s encryption batch: %w", table, column, err)
				}
			}
		}
	}
	if _, err := db.ExecContext(ctx, `INSERT OR REPLACE INTO whatsmeow_store_encryption_meta (version, migrated_at) VALUES (1, ?)`, time.Now().UnixMilli()); err != nil {
		return fmt.Errorf("record WhatsApp encryption migration: %w", err)
	}
	return nil
}
