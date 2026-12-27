import { DraftForm } from "./DraftForm";
import { ActionLabel } from "./ActionLabel";
import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { useTranslation } from "react-i18next";

import {
  ApiProblemError,
  profileApi,
  type AccountProfileResponse,
} from "../lib/apiClient";
import {
  getNameInitials,
  notifyProfileAvatarChanged,
  prepareProfileAvatarImage,
  type PreparedProfileAvatar,
} from "../lib/imageUpload";
import { ModalDialog } from "./ModalDialog";
import { ToastBanner } from "./ToastBanner";

interface ProfileEditModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly fallbackName?: string | null;
  readonly onPendingName?: (name: string | null) => void;
  readonly onSaved?: (profile: AccountProfileResponse) => void;
  readonly onProfileUpdated?: (profile: AccountProfileResponse) => void;
}

export function ProfileEditModal({
  open,
  onClose,
  fallbackName,
  onPendingName,
  onSaved,
  onProfileUpdated,
}: ProfileEditModalProps) {
  const { t } = useTranslation();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [profile, setProfile] = useState<AccountProfileResponse | null>(null);
  const [fullName, setFullName] = useState(fallbackName ?? "");
  const [contactPhone, setContactPhone] = useState("");
  const [pendingPhoto, setPendingPhoto] = useState<PreparedProfileAvatar | null>(null);
  const [removePhotoRequested, setRemovePhotoRequested] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const ac = new AbortController();
    setLoading(true);
    setProfile(null);
    setFullName("");
    setContactPhone("");
    setError(null);
    setSuccess(null);
    setPendingPhoto(null);
    setRemovePhotoRequested(false);

    profileApi
      .getMe(ac.signal)
      .then((me) => {
        setProfile(me);
        setFullName(me.full_name);
        setContactPhone(me.contact_phone ?? "");
      })
      .catch((err) => {
        if (ac.signal.aborted) return;
        setError(err instanceof ApiProblemError ? err.detail : "Unable to load profile details.");
      })
      .finally(() => {
        if (!ac.signal.aborted) setLoading(false);
      });

    return () => {
      ac.abort();
      setLoading(true);
    };
  }, [open]);

  const initialName = profile?.full_name ?? fallbackName ?? "";
  const initialPhone = profile?.contact_phone ?? "";
  const hasExistingAvatar = Boolean(profile?.avatar_data_url);
  const currentAvatarPreview = removePhotoRequested
    ? null
    : (pendingPhoto?.preview_data_url ?? profile?.avatar_data_url ?? null);

  const nameChanged = fullName.trim() !== initialName.trim() && fullName.trim().length >= 2;
  const phoneChanged = contactPhone.trim() !== initialPhone.trim();
  const avatarChanged =
    pendingPhoto !== null || (removePhotoRequested && hasExistingAvatar);
  const hasChanges = Boolean(profile && (nameChanged || phoneChanged || avatarChanged));

  async function handleFileSelect(e: ChangeEvent<HTMLInputElement>) {
    setError(null);
    setSuccess(null);
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const prepared = await prepareProfileAvatarImage(file);
      setPendingPhoto(prepared);
      setRemovePhotoRequested(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to prepare selected image.");
    }
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (!profile || !hasChanges || saving) return;
    setSaving(true);
    if (nameChanged) onPendingName?.(fullName.trim());
    setError(null);
    setSuccess(null);

    try {
      let latestAvatarUrl = profile?.avatar_data_url ?? null;
      let latestAvatarMime = profile?.avatar_mime_type ?? null;
      let latestAvatarUpdated = profile?.avatar_updated_at ?? null;

      if (pendingPhoto) {
        const uploaded = await profileApi.uploadAvatar({
          mime_type: pendingPhoto.mime_type,
          image_base64: pendingPhoto.image_base64,
        });
        latestAvatarUrl = uploaded.avatar_data_url;
        latestAvatarMime = uploaded.mime_type;
        latestAvatarUpdated = uploaded.updated_at;
        notifyProfileAvatarChanged(uploaded.avatar_data_url);
      } else if (removePhotoRequested && hasExistingAvatar) {
        await profileApi.deleteAvatar();
        latestAvatarUrl = null;
        latestAvatarMime = null;
        latestAvatarUpdated = null;
        notifyProfileAvatarChanged(null);
      }

      let updatedAccount: AccountProfileResponse | null = profile;
      if (nameChanged || phoneChanged) {
        updatedAccount = await profileApi.updateMe({
          ...(nameChanged ? { full_name: fullName.trim() } : {}),
          ...(phoneChanged ? { contact_phone: contactPhone.trim() } : {}),
        });
      }

      if (updatedAccount) {
        const merged: AccountProfileResponse = {
          ...updatedAccount,
          avatar_data_url: latestAvatarUrl,
          avatar_mime_type: latestAvatarMime,
          avatar_updated_at: latestAvatarUpdated,
        };
        setProfile(merged);
        setFullName(merged.full_name);
        setContactPhone(merged.contact_phone ?? "");
        onSaved?.(merged);
        onProfileUpdated?.(merged);
      }

      setPendingPhoto(null);
      setRemovePhotoRequested(false);
      setSuccess(t("portal.profileSaved"));
      return true;
    } catch (err) {
      setError(err instanceof ApiProblemError ? err.detail : "Unable to update profile.");
    } finally {
      onPendingName?.(null);
      setSaving(false);
    }
  }

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      eyebrow={t("app.name")}
      title={t("portal.editProfile")}
      subtitle={profile?.email ?? undefined}
      maxWidthPx={500}
      testId="profile-edit-modal"
    >
      {loading ? (
        <div className="cs-inline-skeleton" role="status" aria-live="polite">
          <div className="cs-skeleton-block" style={{ width: 68, height: 68, borderRadius: "50%" }} />
          <div className="cs-skeleton-block" style={{ width: "75%", height: 18 }} />
          <div className="cs-skeleton-block" style={{ width: "55%", height: 16 }} />
        </div>
      ) : !profile ? (
        <p role="alert">{error ?? "Unable to load profile details."}</p>
      ) : (
        <DraftForm
          draft="account-profile"
          fields={{
            fullName: [fullName, setFullName],
            contactPhone: [contactPhone, setContactPhone],
          }} className="cs-form" aria-busy={saving} onSubmit={handleSave}>
          <div className="cs-profile-photo-row">
            <div className="cs-avatar-circle cs-avatar-lg" aria-label="Profile photo preview">
              {currentAvatarPreview ? (
                <img src={currentAvatarPreview} alt={fullName || "Profile"} />
              ) : (
                <span>{getNameInitials(fullName || profile?.email || "NA")}</span>
              )}
            </div>
            <div className="cs-profile-photo-actions">
              <label className="cs-btn cs-btn-secondary cs-btn-compact cs-avatar-upload-btn">
                <span>
                  {currentAvatarPreview
                    ? t("portal.changePhoto", "Change photo")
                    : t("portal.uploadPhoto", "Upload photo")}
                </span>
                <input
                  disabled={saving}
                  type="file"
                  data-testid="modal-avatar-input"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => void handleFileSelect(e)}
                  style={{ display: "none" }}
                />
              </label>
              {currentAvatarPreview && (
                <button
                  disabled={saving}
                  type="button"
                  className="cs-btn cs-btn-quiet cs-btn-compact"
                  data-testid="modal-remove-avatar-btn"
                  onClick={() => {
                    setPendingPhoto(null);
                    setRemovePhotoRequested(true);
                    setSuccess(null);
                  }}
                >
                  {t("portal.removePhoto", "Remove photo")}
                </button>
              )}
              <span className="cs-field-hint">{t("portal.profilePhotoHint")}</span>
            </div>
          </div>

          <label className="cs-field">
            <span>{t("register.fullName")}</span>
            <input
              disabled={saving}
              type="text"
              data-testid="modal-profile-fullname"
              required
              minLength={2}
              maxLength={150}
              value={fullName}
              onChange={(e) => {
                setFullName(e.target.value);
                setSuccess(null);
              }}
            />
          </label>

          <label className="cs-field">
            <span>{t("register.contactNumber")}</span>
            <input
              disabled={saving}
              type="tel"
              data-testid="modal-profile-phone"
              maxLength={24}
              placeholder="+91 98765 43210"
              value={contactPhone}
              onChange={(e) => {
                setContactPhone(e.target.value);
                setSuccess(null);
              }}
            />
          </label>

          {error && (
            <ToastBanner tone="error" message={error} onDismiss={() => setError(null)} />
          )}
          {success && (
            <ToastBanner tone="info" message={success} onDismiss={() => setSuccess(null)} />
          )}

          {!hasChanges && !success && (
            <p className="cs-muted" style={{ margin: 0, fontSize: "0.84rem" }}>
              {t("portal.noChangesYet")}
            </p>
          )}

          <div className="cs-action-row" style={{ justifyContent: "flex-end" }}>
            <button
              type="button"
              className="cs-btn cs-btn-quiet"
              onClick={onClose}
            >
              {t("portal.cancelEdit", "Cancel")}
            </button>
            {hasChanges && (
              <button
                type="submit"
                className="cs-btn cs-btn-primary"
                data-testid="modal-save-profile-btn"
                disabled={saving}
              >
                <ActionLabel pending={saving} idle={t("portal.saveUpdatedProfile")} busy={t("portal.savingProfile")} />
              </button>
            )}
          </div>
        </DraftForm>
      )}
    </ModalDialog>
  );
}
