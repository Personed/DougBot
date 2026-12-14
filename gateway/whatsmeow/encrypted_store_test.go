package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/hex"
	"path/filepath"
	"strings"
	"testing"

	"go.mau.fi/whatsmeow/proto/waAdv"
	"go.mau.fi/whatsmeow/store/sqlstore"
	"go.mau.fi/whatsmeow/types"
)

var testStoreKey = bytes.Repeat([]byte{7}, 32)

func TestStoreKeyMatchesTypeScriptDerivation(t *testing.T) {
	key, err := storeKeyFromSecret("test-master-secret-that-is-long-enough-000")
	if err != nil {
		t.Fatalf("derive store key: %v", err)
	}
	const want = "080c99a42ae0893c79352bd410b2768178ea1e06298603b4514839deb81c287a"
	if hex.EncodeToString(key) != want {
		t.Fatalf("store key does not match TypeScript derivation: got %x want %s", key, want)
	}
}

func TestStoreEncryptionRoundTripAndAAD(t *testing.T) {
	key := bytes.Repeat([]byte{3}, 32)
	plain := []byte("noise-private-key")
	sealed, err := encryptStoreBytes(key, plain, "whatsmeow_device", "noise_key")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(sealed, "v1.") || strings.Contains(sealed, string(plain)) {
		t.Fatalf("not a sealed AES-GCM value: %q", sealed)
	}
	opened, err := decryptStoreText(key, sealed, "whatsmeow_device", "noise_key")
	if err != nil || !bytes.Equal(opened, plain) {
		t.Fatalf("round trip: %v %x", err, opened)
	}
	if _, err := decryptStoreText(key, sealed, "whatsmeow_device", "identity_key"); err == nil {
		t.Fatal("ciphertext opened with another column's associated data")
	}
	if _, err := decryptStoreText(bytes.Repeat([]byte{4}, 32), sealed, "whatsmeow_device", "noise_key"); err == nil {
		t.Fatal("ciphertext opened with another key")
	}
}

func openTestEncryptedDB(t *testing.T, path string) *sql.DB {
	t.Helper()
	db, err := openWhatsappStoreDB(path, testStoreKey)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func TestEncryptedSQLiteDriverSealsAndReadsSessionRows(t *testing.T) {
	path := filepath.Join(t.TempDir(), "whatsapp.db")
	db := openTestEncryptedDB(t, path)
	ctx := context.Background()
	_, err := db.ExecContext(ctx, `CREATE TABLE whatsmeow_sessions (
		our_jid TEXT,
		their_id TEXT,
		session bytea,
		PRIMARY KEY (our_jid, their_id)
	)`)
	if err != nil {
		t.Fatal(err)
	}
	plain := []byte("session-material-that-must-not-rest-in-plaintext")
	if _, err := db.ExecContext(ctx,
		`INSERT INTO whatsmeow_sessions (our_jid, their_id, session) VALUES (?, ?, ?)`,
		"me@s.whatsapp.net", "them@s.whatsapp.net", plain,
	); err != nil {
		t.Fatal(err)
	}

	var roundTrip []byte
	if err := db.QueryRowContext(ctx,
		`SELECT session FROM whatsmeow_sessions WHERE our_jid=? AND their_id=?`,
		"me@s.whatsapp.net", "them@s.whatsapp.net",
	).Scan(&roundTrip); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(roundTrip, plain) {
		t.Fatalf("encrypted driver read %x, want %x", roundTrip, plain)
	}

	raw, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	var stored string
	var kind string
	if err := raw.QueryRow(`SELECT session, typeof(session) FROM whatsmeow_sessions`).Scan(&stored, &kind); err != nil {
		t.Fatal(err)
	}
	if kind != "text" || !strings.HasPrefix(stored, "v1.") || strings.Contains(stored, string(plain)) {
		t.Fatalf("stored session is not sealed text: kind=%s value=%q", kind, stored)
	}
}

func TestWhatsappStoreEncryptionMigrationRebuildsChecksAndSealsPlaintext(t *testing.T) {
	path := filepath.Join(t.TempDir(), "whatsapp.db")
	ctx := context.Background()
	plain, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	_, err = plain.ExecContext(ctx, `CREATE TABLE whatsmeow_device (
		jid TEXT PRIMARY KEY,
		lid TEXT,
		facebook_uuid uuid,
		registration_id BIGINT NOT NULL CHECK ( registration_id >= 0 AND registration_id < 4294967296 ),
		noise_key bytea NOT NULL CHECK ( length(noise_key) = 32 ),
		identity_key bytea NOT NULL CHECK ( length(identity_key) = 32 ),
		signed_pre_key bytea NOT NULL CHECK ( length(signed_pre_key) = 32 ),
		signed_pre_key_id INTEGER NOT NULL CHECK ( signed_pre_key_id >= 0 AND signed_pre_key_id < 16777216 ),
		signed_pre_key_sig bytea NOT NULL CHECK ( length(signed_pre_key_sig) = 64 ),
		adv_key bytea NOT NULL,
		adv_details bytea NOT NULL,
		adv_account_sig bytea NOT NULL CHECK ( length(adv_account_sig) = 64 ),
		adv_account_sig_key bytea NOT NULL CHECK ( length(adv_account_sig_key) = 32 ),
		adv_device_sig bytea NOT NULL CHECK ( length(adv_device_sig) = 64 ),
		platform TEXT NOT NULL DEFAULT '',
		business_name TEXT NOT NULL DEFAULT '',
		push_name TEXT NOT NULL DEFAULT '',
		lid_migration_ts BIGINT NOT NULL DEFAULT 0,
		companion_meta_nonce TEXT NOT NULL DEFAULT ''
	)`)
	if err != nil {
		t.Fatal(err)
	}
	noise := bytes.Repeat([]byte{9}, 32)
	key32 := bytes.Repeat([]byte{8}, 32)
	sig := bytes.Repeat([]byte{6}, 64)
	_, err = plain.ExecContext(ctx, `INSERT INTO whatsmeow_device (
		jid, lid, registration_id, noise_key, identity_key, signed_pre_key, signed_pre_key_id, signed_pre_key_sig,
		adv_key, adv_details, adv_account_sig, adv_account_sig_key, adv_device_sig,
		platform, business_name, push_name, facebook_uuid, lid_migration_ts, companion_meta_nonce
	) VALUES (?, '', 1, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, '', '', '', NULL, 0, '')`,
		"device@s.whatsapp.net", noise, key32, key32, sig, key32, []byte("details"), sig, key32, sig,
	)
	if err != nil {
		t.Fatal(err)
	}
	if err := plain.Close(); err != nil {
		t.Fatal(err)
	}

	db := openTestEncryptedDB(t, path)
	if err := migrateWhatsappStoreEncryption(ctx, db, testStoreKey); err != nil {
		t.Fatal(err)
	}
	var ddl string
	if err := db.QueryRowContext(ctx, `SELECT sql FROM sqlite_master WHERE type='table' AND name='whatsmeow_device'`).Scan(&ddl); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(strings.ToLower(ddl), "length(noise_key)") {
		t.Fatalf("fixed-length CHECK survived migration: %s", ddl)
	}
	var roundTrip []byte
	if err := db.QueryRowContext(ctx, `SELECT noise_key FROM whatsmeow_device WHERE jid=?`, "device@s.whatsapp.net").Scan(&roundTrip); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(roundTrip, noise) {
		t.Fatalf("migrated noise key read %x, want %x", roundTrip, noise)
	}

	raw, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	var stored string
	if err := raw.QueryRow(`SELECT noise_key FROM whatsmeow_device`).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(stored, "v1.") || len(stored) <= len(noise) {
		t.Fatalf("migrated noise key is not sealed: %q", stored)
	}

	// A second boot is a no-op and does not corrupt or double-encrypt the row.
	if err := migrateWhatsappStoreEncryption(ctx, db, testStoreKey); err != nil {
		t.Fatal(err)
	}
	var again []byte
	if err := db.QueryRowContext(ctx, `SELECT noise_key FROM whatsmeow_device WHERE jid=?`, "device@s.whatsapp.net").Scan(&again); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(again, noise) {
		t.Fatalf("second migration changed the key: %x", again)
	}
	var storedAgain string
	if err := raw.QueryRow(`SELECT noise_key FROM whatsmeow_device`).Scan(&storedAgain); err != nil {
		t.Fatal(err)
	}
	if storedAgain != stored {
		t.Fatal("second migration rewrote an already sealed row")
	}

	// If a boot is interrupted after some batches committed but before the migration marker, the next boot skips
	// sealed text rows and resumes with the plaintext blobs instead of re-encrypting everything from the start.
	secondNoise := bytes.Repeat([]byte{2}, 32)
	_, err = raw.Exec(`INSERT INTO whatsmeow_device (
		jid, lid, registration_id, noise_key, identity_key, signed_pre_key, signed_pre_key_id, signed_pre_key_sig,
		adv_key, adv_details, adv_account_sig, adv_account_sig_key, adv_device_sig,
		platform, business_name, push_name, facebook_uuid, lid_migration_ts, companion_meta_nonce
	) VALUES (?, '', 1, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, '', '', '', NULL, 0, '')`,
		"second@s.whatsapp.net", secondNoise, key32, key32, sig, key32, []byte("details"), sig, key32, sig,
	)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := raw.Exec(`DELETE FROM whatsmeow_store_encryption_meta WHERE version=1`); err != nil {
		t.Fatal(err)
	}
	if err := migrateWhatsappStoreEncryption(ctx, db, testStoreKey); err != nil {
		t.Fatal(err)
	}
	var firstAfterResume string
	if err := raw.QueryRow(`SELECT noise_key FROM whatsmeow_device WHERE jid=?`, "device@s.whatsapp.net").Scan(&firstAfterResume); err != nil {
		t.Fatal(err)
	}
	if firstAfterResume != stored {
		t.Fatal("resumed migration rewrote an already sealed row")
	}
	var secondRoundTrip []byte
	if err := db.QueryRowContext(ctx, `SELECT noise_key FROM whatsmeow_device WHERE jid=?`, "second@s.whatsapp.net").Scan(&secondRoundTrip); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(secondRoundTrip, secondNoise) {
		t.Fatalf("resumed migration read %x, want %x", secondRoundTrip, secondNoise)
	}
}

func TestSQLStoreDeviceKeysAreSealedAtRestAndReadableThroughWhatsmeow(t *testing.T) {
	path := filepath.Join(t.TempDir(), "whatsapp.db")
	ctx := context.Background()
	db := openTestEncryptedDB(t, path)
	container := sqlstore.NewWithDB(db, "sqlite", nil)
	if err := container.Upgrade(ctx); err != nil {
		t.Fatal(err)
	}
	if err := migrateWhatsappStoreEncryption(ctx, db, testStoreKey); err != nil {
		t.Fatal(err)
	}

	device := container.NewDevice()
	jid := types.NewJID("5511999999999", types.DefaultUserServer)
	device.ID = &jid
	device.Account = &waAdv.ADVSignedDeviceIdentity{
		Details:             []byte("account-details"),
		AccountSignature:    bytes.Repeat([]byte{5}, 64),
		AccountSignatureKey: bytes.Repeat([]byte{4}, 32),
		DeviceSignature:     bytes.Repeat([]byte{3}, 64),
	}
	if err := container.PutDevice(ctx, device); err != nil {
		t.Fatal(err)
	}
	loaded, err := container.GetDevice(ctx, jid)
	if err != nil {
		t.Fatal(err)
	}
	if loaded == nil || !bytes.Equal(loaded.NoiseKey.Priv[:], device.NoiseKey.Priv[:]) {
		t.Fatal("loaded device noise key does not match the saved key")
	}
	if !bytes.Equal(loaded.Account.Details, []byte("account-details")) {
		t.Fatal("loaded device account details do not match")
	}

	raw, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	for _, column := range []string{"noise_key", "identity_key", "signed_pre_key", "adv_key", "adv_details"} {
		var stored string
		if err := raw.QueryRow(`SELECT `+column+` FROM whatsmeow_device WHERE jid=?`, jid.String()).Scan(&stored); err != nil {
			t.Fatal(err)
		}
		if !strings.HasPrefix(stored, "v1.") {
			t.Fatalf("%s is not sealed at rest: %q", column, stored)
		}
	}
}
