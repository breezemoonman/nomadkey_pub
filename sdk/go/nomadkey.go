// Package nomadkey 提供 100% Go 标准库实现的零第三方依赖 NomadKey 参考客户端（MIT-0 / 公共领域）。
// 可选单文件拷贝即用；也可完全不引入本文件，直接依据 spec/openapi.yaml 与 spec/PROTOCOL.md 接入。
// 严格遵循 spec/PROTOCOL.md 第 2、5、8.3 节：直接对原始字节执行 Ed25519 验签。
package nomadkey

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	ProtocolVersion        = 1
	ProtocolIssuer         = "nomadkey"
	UpdateManifestType     = "update_manifest"
	ArtifactSigDomain      = "nomadkey:artifact:v1"
	DefaultGracePeriodSecs = 7 * 86400
	DefaultRefreshHintSecs = 7 * 86400
	DefaultTimeout         = 8 * time.Second
)

// APIError 表示服务端返回的结构化协议错误，支持通过 errors.As 判断精准吊销 (IsRevoked)。
type APIError struct {
	StatusCode int
	Code       string
	Message    string
}

func (e *APIError) Error() string {
	if e.Code != "" {
		return fmt.Sprintf("nomadkey http %d (%s): %s", e.StatusCode, e.Code, e.Message)
	}
	return fmt.Sprintf("nomadkey http %d: %s", e.StatusCode, e.Message)
}

// IsRevoked 精准判定 HTTP 403 + ERR_LICENSE_REVOKED（协议规定的唯一清除本地凭证条件）。
func (e *APIError) IsRevoked() bool {
	return e.StatusCode == http.StatusForbidden && e.Code == "ERR_LICENSE_REVOKED"
}

type LicensePayload struct {
	V            int     `json:"v"`
	Iss          string  `json:"iss"`
	Type         *string `json:"type,omitempty"`
	Kid          string  `json:"kid"`
	AppID        string  `json:"app_id"`
	LicID        string  `json:"lic_id"`
	LicenseMode  string  `json:"license_mode"`
	Tier         string  `json:"tier"`
	DeviceHash   string  `json:"device_hash"`
	Iat          int64   `json:"iat"`
	Exp          *int64  `json:"exp"`
	UpdatesUntil *int64  `json:"updates_until"`
}

type VerifyContext struct {
	AppID           string
	DeviceHash      string
	AppBuildTs      int64
	NowTs           int64
	GracePeriodSecs int64
	RefreshHintSecs int64
}

type VerifyResult struct {
	Status       string
	Tier         string
	LicenseMode  string
	NeedsRefresh bool
	Reason       string
	Payload      *LicensePayload
}

type ReleaseArtifact struct {
	URLs           []string `json:"urls"`
	SHA256         string   `json:"sha256"`
	SizeBytes      int64    `json:"size_bytes"`
	InstallerType  string   `json:"installer_type,omitempty"`
	ArtifactKid    string   `json:"artifact_kid,omitempty"`
	ArtifactSig    string   `json:"artifact_sig,omitempty"`
	TauriSignature string   `json:"tauri_signature,omitempty"`
}

type ReleaseNode struct {
	Version         string          `json:"version"`
	VersionCode     int64           `json:"version_code"`
	BuildTs         int64           `json:"build_ts"`
	IsBridgeRelease bool            `json:"is_bridge_release"`
	Mandatory       bool            `json:"mandatory"`
	ReleaseNotes    string          `json:"release_notes"`
	PublishedAt     int64           `json:"published_at"`
	Artifact        ReleaseArtifact `json:"artifact"`
}

type LatestReleaseNotice struct {
	Version               string  `json:"version"`
	VersionCode           int64   `json:"version_code"`
	BuildTs               int64   `json:"build_ts"`
	ReleaseNotes          string  `json:"release_notes"`
	RequiresUpdateRenewal bool    `json:"requires_update_renewal"`
	RenewalURL            *string `json:"renewal_url"`
}

type UpdateManifestPayload struct {
	V               int                  `json:"v"`
	Iss             string               `json:"iss"`
	Type            string               `json:"type"`
	Kid             string               `json:"kid"`
	AppID           string               `json:"app_id"`
	Channel         string               `json:"channel"`
	Platform        string               `json:"platform"`
	Iat             int64                `json:"iat"`
	Exp             int64                `json:"exp"`
	ForceMinVersion *string              `json:"force_min_version"`
	EligibleRelease *ReleaseNode         `json:"eligible_release"`
	LatestRelease   *LatestReleaseNotice `json:"latest_release"`
}

type VerifyUpdateManifestContext struct {
	AppID                  string
	Platform               string
	NowTs                  int64
	CurrentVersionCode     int64
	LocalUpdatesUntil      *int64
	ReleaseKeyRing         map[string]string
	RequireColdArtifactSig bool
}

type VerifyUpdateManifestResult struct {
	OK       bool
	Reason   string
	Manifest *UpdateManifestPayload
}

// ComputeDeviceHash 计算隔离设备指纹：SHA-256(platformMachineID + ":" + appID) 小写 64 位 Hex。
func ComputeDeviceHash(platformMachineID, appID string) string {
	sum := sha256.Sum256([]byte(platformMachineID + ":" + appID))
	return hex.EncodeToString(sum[:])
}

// VerifyOfflineToken 严格执行 7 步原始字节 Ed25519 离线验签（零第三方依赖）。
func VerifyOfflineToken(token string, ctx VerifyContext, keyRing map[string]string) VerifyResult {
	parts := strings.Split(strings.TrimSpace(token), ".")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return VerifyResult{Status: "Invalid", Reason: "malformed_structure"}
	}
	payloadBytes, err1 := base64.RawURLEncoding.DecodeString(parts[0])
	sigBytes, err2 := base64.RawURLEncoding.DecodeString(parts[1])
	if err1 != nil || err2 != nil || len(sigBytes) != ed25519.SignatureSize {
		return VerifyResult{Status: "Invalid", Reason: "decode_failed"}
	}

	var p LicensePayload
	if err := json.Unmarshal(payloadBytes, &p); err != nil {
		return VerifyResult{Status: "Invalid", Reason: "invalid_json"}
	}

	pubB64, ok := keyRing[p.Kid]
	if !ok {
		return VerifyResult{Status: "Invalid", Reason: "unknown_kid"}
	}
	pubRaw, err := base64.RawURLEncoding.DecodeString(pubB64)
	if err != nil || len(pubRaw) != ed25519.PublicKeySize {
		return VerifyResult{Status: "Invalid", Reason: "invalid_public_key"}
	}
	if !ed25519.Verify(ed25519.PublicKey(pubRaw), payloadBytes, sigBytes) {
		return VerifyResult{Status: "Invalid", Reason: "bad_signature"}
	}

	if p.V != ProtocolVersion || p.Iss != ProtocolIssuer {
		return VerifyResult{Status: "Invalid", Reason: "bad_version_or_issuer"}
	}
	if p.Type != nil {
		return VerifyResult{Status: "Invalid", Reason: "unexpected_non_license_token"}
	}
	if p.AppID != ctx.AppID {
		return VerifyResult{Status: "Invalid", Reason: "app_mismatch"}
	}
	if p.DeviceHash != ctx.DeviceHash {
		return VerifyResult{Status: "Invalid", Reason: "device_mismatch"}
	}
	if (p.LicenseMode != "perpetual" && p.LicenseMode != "subscription" && p.LicenseMode != "trial") ||
		p.Tier == "" || p.LicID == "" || p.Iat <= 0 {
		return VerifyResult{Status: "Invalid", Reason: "invalid_claims"}
	}

	if p.UpdatesUntil != nil && ctx.AppBuildTs > *p.UpdatesUntil {
		return VerifyResult{Status: "UpdateExpired", Tier: p.Tier, LicenseMode: p.LicenseMode, Payload: &p}
	}
	if p.Exp == nil {
		if p.LicenseMode != "perpetual" {
			return VerifyResult{Status: "Invalid", Reason: "null_exp_forbidden_for_non_perpetual"}
		}
		return VerifyResult{Status: "Active", Tier: p.Tier, LicenseMode: p.LicenseMode, NeedsRefresh: false, Payload: &p}
	}

	grace := ctx.GracePeriodSecs
	if grace <= 0 {
		grace = DefaultGracePeriodSecs
	}
	refreshHint := ctx.RefreshHintSecs
	if refreshHint <= 0 {
		refreshHint = DefaultRefreshHintSecs
	}

	if ctx.NowTs <= *p.Exp {
		return VerifyResult{
			Status:       "Active",
			Tier:         p.Tier,
			LicenseMode:  p.LicenseMode,
			NeedsRefresh: ctx.NowTs >= p.Iat+refreshHint,
			Payload:      &p,
		}
	}
	if ctx.NowTs <= *p.Exp+grace {
		return VerifyResult{
			Status:       "GracePeriod",
			Tier:         p.Tier,
			LicenseMode:  p.LicenseMode,
			NeedsRefresh: true,
			Payload:      &p,
		}
	}
	return VerifyResult{Status: "Invalid", Reason: "hard_expired"}
}

// VerifyUpdateManifest 严格遵循 spec/PROTOCOL.md 第 8.3 节执行 6 步更新清单验签（支持可选冷密钥双签）。
func VerifyUpdateManifest(
	signedManifest string,
	ctx VerifyUpdateManifestContext,
	keyRing map[string]string,
) VerifyUpdateManifestResult {
	parts := strings.Split(strings.TrimSpace(signedManifest), ".")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return VerifyUpdateManifestResult{OK: false, Reason: "malformed_structure"}
	}
	manifestBytes, err1 := base64.RawURLEncoding.DecodeString(parts[0])
	sigBytes, err2 := base64.RawURLEncoding.DecodeString(parts[1])
	if err1 != nil || err2 != nil || len(sigBytes) != ed25519.SignatureSize {
		return VerifyUpdateManifestResult{OK: false, Reason: "decode_failed"}
	}

	var m UpdateManifestPayload
	if err := json.Unmarshal(manifestBytes, &m); err != nil {
		return VerifyUpdateManifestResult{OK: false, Reason: "invalid_json"}
	}
	pubB64, ok := keyRing[m.Kid]
	if !ok {
		return VerifyUpdateManifestResult{OK: false, Reason: "unknown_kid"}
	}
	pubRaw, err := base64.RawURLEncoding.DecodeString(pubB64)
	if err != nil || len(pubRaw) != ed25519.PublicKeySize {
		return VerifyUpdateManifestResult{OK: false, Reason: "invalid_public_key"}
	}
	if !ed25519.Verify(ed25519.PublicKey(pubRaw), manifestBytes, sigBytes) {
		return VerifyUpdateManifestResult{OK: false, Reason: "bad_signature"}
	}
	if m.V != ProtocolVersion || m.Iss != ProtocolIssuer || m.Type != UpdateManifestType {
		return VerifyUpdateManifestResult{OK: false, Reason: "invalid_manifest_header"}
	}
	if m.AppID != ctx.AppID {
		return VerifyUpdateManifestResult{OK: false, Reason: "app_mismatch"}
	}
	if m.Platform != ctx.Platform {
		return VerifyUpdateManifestResult{OK: false, Reason: "platform_mismatch"}
	}
	nowTs := ctx.NowTs
	if nowTs <= 0 {
		nowTs = time.Now().Unix()
	}
	if m.Iat <= 0 || m.Exp <= 0 || nowTs > m.Exp {
		return VerifyUpdateManifestResult{OK: false, Reason: "manifest_expired"}
	}

	if m.EligibleRelease != nil {
		rel := m.EligibleRelease
		if ctx.CurrentVersionCode > 0 && rel.VersionCode <= ctx.CurrentVersionCode {
			return VerifyUpdateManifestResult{OK: false, Reason: "downgrade_rejected"}
		}
		if ctx.LocalUpdatesUntil != nil && rel.BuildTs > *ctx.LocalUpdatesUntil {
			return VerifyUpdateManifestResult{OK: false, Reason: "exceeds_local_updates_until"}
		}
		enforceCold := ctx.RequireColdArtifactSig || len(ctx.ReleaseKeyRing) > 0
		if enforceCold {
			if len(ctx.ReleaseKeyRing) == 0 {
				return VerifyUpdateManifestResult{OK: false, Reason: "missing_release_key_ring"}
			}
			if rel.Artifact.ArtifactKid == "" || rel.Artifact.ArtifactSig == "" {
				return VerifyUpdateManifestResult{OK: false, Reason: "missing_cold_artifact_sig"}
			}
			coldPubB64, hasCold := ctx.ReleaseKeyRing[rel.Artifact.ArtifactKid]
			if !hasCold {
				return VerifyUpdateManifestResult{OK: false, Reason: "unknown_release_kid"}
			}
			coldPubRaw, errPub := base64.RawURLEncoding.DecodeString(coldPubB64)
			coldSigRaw, errSig := base64.RawURLEncoding.DecodeString(rel.Artifact.ArtifactSig)
			if errPub != nil || len(coldPubRaw) != ed25519.PublicKeySize ||
				errSig != nil || len(coldSigRaw) != ed25519.SignatureSize {
				return VerifyUpdateManifestResult{OK: false, Reason: "invalid_cold_artifact_sig_format"}
			}
			canonical := strings.Join([]string{
				ArtifactSigDomain,
				m.AppID,
				rel.Version,
				strconv.FormatInt(rel.VersionCode, 10),
				strconv.FormatInt(rel.BuildTs, 10),
				m.Platform,
				strings.ToLower(rel.Artifact.SHA256),
				strconv.FormatInt(rel.Artifact.SizeBytes, 10),
			}, "\n")
			if !ed25519.Verify(ed25519.PublicKey(coldPubRaw), []byte(canonical), coldSigRaw) {
				return VerifyUpdateManifestResult{OK: false, Reason: "bad_cold_artifact_signature"}
			}
		}
	}

	return VerifyUpdateManifestResult{OK: true, Manifest: &m}
}

type Client struct {
	BaseURL        string
	AppID          string
	KeyRing        map[string]string
	ReleaseKeyRing map[string]string
	HTTPClient     *http.Client
}

type ActivateResponse struct {
	OK                 bool   `json:"ok"`
	Token              string `json:"token"`
	LicenseMode        string `json:"license_mode"`
	Tier               string `json:"tier"`
	IsPermanentOffline bool   `json:"is_permanent_offline"`
	Exp                *int64 `json:"exp"`
	UpdatesUntil       *int64 `json:"updates_until"`
	ServerTs           int64  `json:"server_ts"`
}

type CheckoutURLOptions struct {
	PlanID     string
	Email      string
	ChannelID  string
	Intent     string // "new" | "renew_updates" | "add_seats"
	LicenseKey string
	Embed      bool
}

type UpdateCheckRequest struct {
	CurrentVersion     string
	CurrentVersionCode int64
	CurrentBuildTs     int64
	Platform           string
	Channel            string
	MachineID          string
	DeviceHash         string
	Token              string
	LocalUpdatesUntil  *int64
}

type UpdateCheckResponse struct {
	OK                  bool                       `json:"ok"`
	SignedManifest      string                     `json:"signed_manifest"`
	Manifest            UpdateManifestPayload      `json:"manifest"`
	ForceUpdateRequired bool                       `json:"force_update_required"`
	VerifiedManifest    VerifyUpdateManifestResult `json:"-"`
}

func (c *Client) BuildCheckoutURL(planID, email string, embed bool) string {
	return c.BuildCheckoutURLWithOptions(CheckoutURLOptions{
		PlanID: planID,
		Email:  email,
		Embed:  embed,
	})
}

func (c *Client) BuildCheckoutURLWithOptions(opts CheckoutURLOptions) string {
	u := strings.TrimRight(c.BaseURL, "/") + "/buy/" + url.PathEscape(c.AppID)
	q := url.Values{}
	if opts.PlanID != "" {
		q.Set("plan", opts.PlanID)
	}
	if opts.Email != "" {
		q.Set("email", opts.Email)
	}
	if opts.ChannelID != "" {
		q.Set("channel", opts.ChannelID)
	}
	if opts.Intent != "" {
		q.Set("intent", opts.Intent)
	}
	if opts.LicenseKey != "" {
		q.Set("license_key", opts.LicenseKey)
	}
	if opts.Embed {
		q.Set("embed", "1")
	}
	if encoded := q.Encode(); encoded != "" {
		return u + "?" + encoded
	}
	return u
}

func (c *Client) postJSON(ctx context.Context, path string, reqBody any, out any) error {
	hc := c.HTTPClient
	if hc == nil {
		hc = &http.Client{Timeout: DefaultTimeout}
	}
	raw, err := json.Marshal(reqBody)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(c.BaseURL, "/")+path, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	resp, err := hc.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 400 {
		var errResp struct {
			ErrorCode string `json:"error_code"`
			Message   string `json:"message"`
			Error     *struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&errResp)
		code := errResp.ErrorCode
		msg := errResp.Message
		if code == "" && errResp.Error != nil {
			code = errResp.Error.Code
		}
		if msg == "" && errResp.Error != nil {
			msg = errResp.Error.Message
		}
		return &APIError{StatusCode: resp.StatusCode, Code: code, Message: msg}
	}
	if out != nil {
		return json.NewDecoder(resp.Body).Decode(out)
	}
	return nil
}

func (c *Client) Activate(ctx context.Context, licenseKey, machineID, deviceName, platform string) (*ActivateResponse, error) {
	return c.ActivateWithBuildTs(ctx, licenseKey, machineID, deviceName, platform, 0)
}

func (c *Client) ActivateWithBuildTs(ctx context.Context, licenseKey, machineID, deviceName, platform string, appBuildTs int64) (*ActivateResponse, error) {
	if licenseKey == "" || machineID == "" {
		return nil, errors.New("licenseKey and machineID are required")
	}
	body := map[string]any{
		"app_id":      c.AppID,
		"license_key": strings.TrimSpace(licenseKey),
		"device_hash": ComputeDeviceHash(machineID, c.AppID),
		"device_name": deviceName,
		"platform":    platform,
	}
	if appBuildTs > 0 {
		body["app_build_ts"] = appBuildTs
	}
	var out ActivateResponse
	if err := c.postJSON(ctx, "/api/v1/activate", body, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) Refresh(ctx context.Context, token, machineID string) (*ActivateResponse, error) {
	return c.RefreshWithBuildTs(ctx, token, machineID, 0)
}

func (c *Client) RefreshWithBuildTs(ctx context.Context, token, machineID string, appBuildTs int64) (*ActivateResponse, error) {
	body := map[string]any{
		"app_id":      c.AppID,
		"token":       token,
		"device_hash": ComputeDeviceHash(machineID, c.AppID),
	}
	if appBuildTs > 0 {
		body["app_build_ts"] = appBuildTs
	}
	var out ActivateResponse
	if err := c.postJSON(ctx, "/api/v1/refresh", body, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) Deactivate(ctx context.Context, token, machineID string) error {
	return c.postJSON(ctx, "/api/v1/deactivate", map[string]any{
		"app_id":      c.AppID,
		"token":       token,
		"device_hash": ComputeDeviceHash(machineID, c.AppID),
	}, nil)
}

// CheckUpdate 检查远程更新并自动执行 signed_manifest 本地 Ed25519 验签。
func (c *Client) CheckUpdate(ctx context.Context, req UpdateCheckRequest) (*UpdateCheckResponse, error) {
	channel := req.Channel
	if channel == "" {
		channel = "stable"
	}
	body := map[string]any{
		"app_id":          c.AppID,
		"current_version": req.CurrentVersion,
		"platform":        req.Platform,
		"channel":         channel,
	}
	if req.CurrentVersionCode > 0 {
		body["current_version_code"] = req.CurrentVersionCode
	}
	if req.CurrentBuildTs > 0 {
		body["current_build_ts"] = req.CurrentBuildTs
	}
	deviceHash := req.DeviceHash
	if deviceHash == "" && req.MachineID != "" {
		deviceHash = ComputeDeviceHash(req.MachineID, c.AppID)
	}
	if deviceHash != "" {
		body["device_hash"] = deviceHash
	}
	if req.Token != "" {
		body["token"] = req.Token
	}

	var out UpdateCheckResponse
	if err := c.postJSON(ctx, "/api/v1/updates/check", body, &out); err != nil {
		return nil, err
	}
	out.VerifiedManifest = VerifyUpdateManifest(
		out.SignedManifest,
		VerifyUpdateManifestContext{
			AppID:              c.AppID,
			Platform:           req.Platform,
			NowTs:              time.Now().Unix(),
			CurrentVersionCode: req.CurrentVersionCode,
			LocalUpdatesUntil:  req.LocalUpdatesUntil,
			ReleaseKeyRing:     c.ReleaseKeyRing,
		},
		c.KeyRing,
	)
	return &out, nil
}
