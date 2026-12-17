import {
  DEFAULT_ASSETS,
  DEFAULT_CAMERA_STOPS,
  DEFAULT_ELEMENTS,
  DEFAULT_RSVPS,
  DEFAULT_SETTINGS,
  DEFAULT_WISHES,
} from '../data/defaultSeed.ts';
import {
  isSupabaseConfigured,
  supabase,
  supabaseAnonKey,
  supabaseUrl,
} from '../lib/supabase.ts';
import { mergeTypography } from '../lib/typography.ts';
import type {
  AdminUser,
  AssetCategory,
  CameraStop,
  CanvasElement,
  GiftAccount,
  InvitationBundle,
  MediaAsset,
  RsvpEntry,
  WeddingSettings,
  WishEntry,
} from '../types/wedding.ts';

const BUNDLE_CACHE_KEY = 'atelier_fleur_bundle_cache_v2';

function readCachedBundle(): InvitationBundle | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(BUNDLE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as InvitationBundle;
    if (!parsed || !parsed.settings || !Array.isArray(parsed.elements)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCachedBundle(bundle: InvitationBundle): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(BUNDLE_CACHE_KEY, JSON.stringify(bundle));
  } catch {
    // Ignore quota errors
  }
}

async function apiJson<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    headers: {
      ...(options?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(options?.headers || {}),
    },
    ...options,
  });
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const data = contentType.includes('application/json')
    ? await res.json().catch(() => ({}))
    : {};
  if (!res.ok || !contentType.includes('application/json')) {
    if ((res.status === 404 || res.status === 405 || !contentType.includes('application/json')) && !isSupabaseConfigured) {
      throw new Error(
        'Koneksi Supabase belum aktif di hosting ini. Pastikan VITE_SUPABASE_URL dan VITE_SUPABASE_ANON_KEY sudah diisi di Environment Variables Vercel lalu redeploy.',
      );
    }
    throw new Error((data as { error?: string }).error || 'Permintaan gagal diproses.');
  }
  return data as T;
}

async function adminApiJson<T>(url: string, options?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {};
  if (supabase) {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  }
  return apiJson<T>(url, {
    ...options,
    headers: {
      ...headers,
      ...((options?.headers as Record<string, string> | undefined) || {}),
    },
  });
}

function isMissingTableOrBucketError(err: unknown): boolean {
  if (!err) return false;
  const code =
    typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : '';
  const msg =
    err instanceof Error
      ? err.message
      : typeof (err as { message?: unknown }).message === 'string'
        ? (err as { message: string }).message
        : String(err);
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    /PGRST205|could not find the table|does not exist|schema cache|bucket not found/i.test(
      msg,
    )
  );
}

function isJwtAuthError(err: unknown): boolean {
  if (!err) return false;
  const code =
    typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : '';
  const msg =
    err instanceof Error
      ? err.message
      : typeof (err as { message?: unknown }).message === 'string'
        ? (err as { message: string }).message
        : String(err);
  return code === 'PGRST301' || /jwt expired|invalid jwt|jws|unauthorized/i.test(msg);
}

async function fetchSupabaseRestAnon<T>(pathWithQuery: string): Promise<T> {
  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error('Konfigurasi Supabase belum lengkap.');
  }
  const res = await fetch(`${supabaseUrl}/rest/v1/${pathWithQuery}`, {
    headers: {
      apikey: supabaseAnonKey,
      Authorization: `Bearer ${supabaseAnonKey}`,
      Accept: 'application/json',
    },
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(errText || `Gagal membaca Supabase (${res.status}).`);
  }
  return (await res.json()) as T;
}

/**
 * Compresses raster images in MB (WebP alpha at 0.78 or smallest WebP/JPEG when opaque)
 * while preserving original pixel dimensions (or capping extreme >1600px uploads).
 */
async function compressImageBlob(
  blob: Blob,
  fileName: string,
  options?: { preserveResolution?: boolean; minSavingsRatio?: number },
): Promise<{ file: File; changed: boolean }> {
  const originalFile =
    blob instanceof File
      ? blob
      : new File([blob], fileName, { type: blob.type || 'image/png' });

  if (typeof window === 'undefined') return { file: originalFile, changed: false };
  const type = (blob.type || '').toLowerCase();
  if (type === 'image/svg+xml' || type === 'image/gif' || !type.startsWith('image/')) {
    return { file: originalFile, changed: false };
  }

  const maxBytesBeforeCompress = 180 * 1024;
  const maxDim = options?.preserveResolution ? Number.POSITIVE_INFINITY : 1600;
  const minSavingsRatio = options?.minSavingsRatio ?? 0.96;

  try {
    const objectUrl = URL.createObjectURL(blob);
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('load failed'));
      el.src = objectUrl;
    });
    URL.revokeObjectURL(objectUrl);

    const w = img.naturalWidth || 0;
    const h = img.naturalHeight || 0;
    if (!w || !h) return { file: originalFile, changed: false };

    const needsResize = Number.isFinite(maxDim) && Math.max(w, h) > maxDim;
    const needsCompress = blob.size > maxBytesBeforeCompress;
    if (!needsResize && !needsCompress) {
      return { file: originalFile, changed: false };
    }

    const scale = needsResize ? Math.min(1, maxDim / Math.max(w, h)) : 1;
    const targetW = Math.max(2, Math.round(w * scale));
    const targetH = Math.max(2, Math.round(h * scale));

    // Check quickly if image actually has transparent pixels
    let hasTransparency = false;
    if (type === 'image/png' || type === 'image/webp') {
      const pw = Math.min(96, targetW);
      const ph = Math.max(2, Math.round((pw * targetH) / targetW));
      const probe = document.createElement('canvas');
      probe.width = pw;
      probe.height = ph;
      const pctx = probe.getContext('2d', { willReadFrequently: true });
      if (pctx) {
        pctx.drawImage(img, 0, 0, pw, ph);
        const pdata = pctx.getImageData(0, 0, pw, ph).data;
        for (let i = 3; i < pdata.length; i += 4) {
          if (pdata[i] < 248) {
            hasTransparency = true;
            break;
          }
        }
      }
      probe.width = 0;
      probe.height = 0;
    }

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { file: originalFile, changed: false };
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const candidates: Array<{ mime: string; ext: string; blob: Blob | null }> = [];
    if (hasTransparency) {
      const webpBlob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/webp', 0.78),
      );
      candidates.push({ mime: 'image/webp', ext: 'webp', blob: webpBlob });
    } else {
      const [webpBlob, jpegBlob] = await Promise.all([
        new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.76)),
        new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.76)),
      ]);
      candidates.push({ mime: 'image/webp', ext: 'webp', blob: webpBlob });
      candidates.push({ mime: 'image/jpeg', ext: 'jpg', blob: jpegBlob });
    }

    canvas.width = 0;
    canvas.height = 0;

    let best: { mime: string; ext: string; blob: Blob } | null = null;
    for (const cand of candidates) {
      if (!cand.blob) continue;
      if (!best || cand.blob.size < best.blob.size) {
        best = { mime: cand.mime, ext: cand.ext, blob: cand.blob };
      }
    }

    if (!best || best.blob.size >= blob.size * minSavingsRatio) {
      return { file: originalFile, changed: false };
    }

    const baseName = fileName.replace(/\.[^.]+$/, '') || 'asset';
    return {
      file: new File([best.blob], `${baseName}.${best.ext}`, { type: best.mime }),
      changed: true,
    };
  } catch {
    return { file: originalFile, changed: false };
  }
}

async function optimizeImageForUpload(file: File): Promise<File> {
  const res = await compressImageBlob(file, file.name, {
    preserveResolution: false,
    minSavingsRatio: 0.95,
  });
  return res.file;
}

// Map DB snake_case <-> TypeScript camelCase for Supabase
function mapSettingsFromDb(row: Record<string, unknown>): WeddingSettings {
  const extra = (row.scene_config as Record<string, unknown> | null) || {};
  return {
    coupleHeadline: String(row.couple_headline ?? DEFAULT_SETTINGS.coupleHeadline),
    brideFullName: String(row.bride_full_name ?? DEFAULT_SETTINGS.brideFullName),
    brideParents: String(row.bride_parents ?? DEFAULT_SETTINGS.brideParents),
    brideBio: String(row.bride_bio ?? DEFAULT_SETTINGS.brideBio),
    groomFullName: String(row.groom_full_name ?? DEFAULT_SETTINGS.groomFullName),
    groomParents: String(row.groom_parents ?? DEFAULT_SETTINGS.groomParents),
    groomBio: String(row.groom_bio ?? DEFAULT_SETTINGS.groomBio),
    weddingDateIso: String(row.wedding_date_iso ?? DEFAULT_SETTINGS.weddingDateIso),
    displayDateText: String(row.display_date_text ?? DEFAULT_SETTINGS.displayDateText),
    cityLocation: String(row.city_location ?? DEFAULT_SETTINGS.cityLocation),
    openingQuote: String(row.opening_quote ?? DEFAULT_SETTINGS.openingQuote),
    openingVerseSource: String(
      row.opening_verse_source ?? DEFAULT_SETTINGS.openingVerseSource,
    ),
    verseTitle: String(extra.verseTitle ?? DEFAULT_SETTINGS.verseTitle),
    verseQuote: String(extra.verseQuote ?? DEFAULT_SETTINGS.verseQuote),
    akadTitle: String(row.akad_title ?? DEFAULT_SETTINGS.akadTitle),
    akadTime: String(row.akad_time ?? DEFAULT_SETTINGS.akadTime),
    akadVenue: String(row.akad_venue ?? DEFAULT_SETTINGS.akadVenue),
    akadAddress: String(row.akad_address ?? DEFAULT_SETTINGS.akadAddress),
    resepsiTitle: String(row.resepsi_title ?? DEFAULT_SETTINGS.resepsiTitle),
    resepsiTime: String(row.resepsi_time ?? DEFAULT_SETTINGS.resepsiTime),
    resepsiVenue: String(row.resepsi_venue ?? DEFAULT_SETTINGS.resepsiVenue),
    resepsiAddress: String(row.resepsi_address ?? DEFAULT_SETTINGS.resepsiAddress),
    mapsUrl: String(row.maps_url ?? DEFAULT_SETTINGS.mapsUrl),
    venueLat: typeof extra.venueLat === 'number' ? extra.venueLat : undefined,
    venueLng: typeof extra.venueLng === 'number' ? extra.venueLng : undefined,
    venuePlaceId:
      typeof extra.venuePlaceId === 'string' && extra.venuePlaceId.trim()
        ? extra.venuePlaceId
        : undefined,
    dressCode: String(row.dress_code ?? DEFAULT_SETTINGS.dressCode),
    giftTitle: String(extra.giftTitle ?? DEFAULT_SETTINGS.giftTitle),
    giftMessage: String(extra.giftMessage ?? DEFAULT_SETTINGS.giftMessage),
    giftBankName: String(extra.giftBankName ?? DEFAULT_SETTINGS.giftBankName),
    giftAccountNumber: String(
      extra.giftAccountNumber ?? DEFAULT_SETTINGS.giftAccountNumber,
    ),
    giftAccountHolder: String(
      extra.giftAccountHolder ?? DEFAULT_SETTINGS.giftAccountHolder,
    ),
    giftAccounts: Array.isArray(extra.giftAccounts) && extra.giftAccounts.length > 0
      ? (extra.giftAccounts as GiftAccount[])
      : [
          {
            id: 'gift-primary',
            label: 'Rekening Tanda Kasih',
            bankName: String(extra.giftBankName ?? DEFAULT_SETTINGS.giftBankName),
            accountNumber: String(
              extra.giftAccountNumber ?? DEFAULT_SETTINGS.giftAccountNumber,
            ),
            accountHolder: String(
              extra.giftAccountHolder ?? DEFAULT_SETTINGS.giftAccountHolder,
            ),
          },
        ],
    closingThanksTitle: String(
      extra.closingThanksTitle ?? DEFAULT_SETTINGS.closingThanksTitle,
    ),
    closingThanksMessage: String(
      extra.closingThanksMessage ?? DEFAULT_SETTINGS.closingThanksMessage,
    ),
    gateImageUrl: String(extra.gateImageUrl ?? DEFAULT_SETTINGS.gateImageUrl),
    smokeImageUrl: String(extra.smokeImageUrl ?? DEFAULT_SETTINGS.smokeImageUrl),
    couplePhotoUrl: String(row.couple_photo_url ?? DEFAULT_SETTINGS.couplePhotoUrl),
    venuePhotoUrl: String(row.venue_photo_url ?? DEFAULT_SETTINGS.venuePhotoUrl),
    skyColorHex: String(row.sky_color_hex ?? DEFAULT_SETTINGS.skyColorHex),
    musicEnabled:
      typeof extra.musicEnabled === 'boolean'
        ? extra.musicEnabled
        : DEFAULT_SETTINGS.musicEnabled,
    musicUrl: String(extra.musicUrl ?? DEFAULT_SETTINGS.musicUrl),
    musicTitle: String(extra.musicTitle ?? DEFAULT_SETTINGS.musicTitle),
    registrationLocked:
      typeof extra.registrationLocked === 'boolean'
        ? extra.registrationLocked
        : true,
    typography: mergeTypography(extra.typography),
    storyMilestones: Array.isArray(row.story_milestones)
      ? (row.story_milestones as WeddingSettings['storyMilestones'])
      : DEFAULT_SETTINGS.storyMilestones,
  };
}

function mapSettingsToDb(s: WeddingSettings): Record<string, unknown> {
  return {
    id: 1,
    couple_headline: s.coupleHeadline,
    bride_full_name: s.brideFullName,
    bride_parents: s.brideParents,
    bride_bio: s.brideBio,
    groom_full_name: s.groomFullName,
    groom_parents: s.groomParents,
    groom_bio: s.groomBio,
    wedding_date_iso: s.weddingDateIso,
    display_date_text: s.displayDateText,
    city_location: s.cityLocation,
    opening_quote: s.openingQuote,
    opening_verse_source: s.openingVerseSource,
    akad_title: s.akadTitle,
    akad_time: s.akadTime,
    akad_venue: s.akadVenue,
    akad_address: s.akadAddress,
    resepsi_title: s.resepsiTitle,
    resepsi_time: s.resepsiTime,
    resepsi_venue: s.resepsiVenue,
    resepsi_address: s.resepsiAddress,
    maps_url: s.mapsUrl,
    dress_code: s.dressCode,
    couple_photo_url: s.couplePhotoUrl,
    venue_photo_url: s.venuePhotoUrl,
    sky_color_hex: s.skyColorHex,
    story_milestones: s.storyMilestones,
    scene_config: {
      verseTitle: s.verseTitle,
      verseQuote: s.verseQuote,
      giftTitle: s.giftTitle,
      giftMessage: s.giftMessage,
      giftBankName: s.giftAccounts?.[0]?.bankName ?? s.giftBankName,
      giftAccountNumber: s.giftAccounts?.[0]?.accountNumber ?? s.giftAccountNumber,
      giftAccountHolder: s.giftAccounts?.[0]?.accountHolder ?? s.giftAccountHolder,
      giftAccounts: s.giftAccounts || [],
      closingThanksTitle: s.closingThanksTitle,
      closingThanksMessage: s.closingThanksMessage,
      gateImageUrl: s.gateImageUrl,
      smokeImageUrl: s.smokeImageUrl,
      musicEnabled: s.musicEnabled,
      musicUrl: s.musicUrl,
      musicTitle: s.musicTitle,
      typography: s.typography,
      venueLat: typeof s.venueLat === 'number' ? s.venueLat : null,
      venueLng: typeof s.venueLng === 'number' ? s.venueLng : null,
      venuePlaceId: s.venuePlaceId || null,
      registrationLocked: s.registrationLocked !== false,
      wishesSeeded: true,
    },
  };
}

function mapElementFromDb(row: Record<string, unknown>): CanvasElement {
  return {
    id: String(row.id),
    assetId: String(row.asset_id),
    label: String(row.label),
    url: String(row.url),
    x: Number(row.x),
    y: Number(row.y),
    z: Number(row.z),
    scale: Number(row.scale),
    rotX: Number(row.rot_x),
    rotY: Number(row.rot_y),
    rotZ: Number(row.rot_z),
    opacity: Number(row.opacity),
    removeWhiteBg: Boolean(row.remove_white_bg),
    centerWindow: Boolean(row.center_window),
    swayAmplitude: Number(row.sway_amplitude),
    swaySpeed: Number(row.sway_speed),
    floatAmplitude: Number(row.float_amplitude),
    chapterIndex: Number(row.chapter_index),
    sortOrder: Number(row.sort_order),
    visible: Boolean(row.visible),
  };
}

function mapElementToDb(el: CanvasElement): Record<string, unknown> {
  return {
    id: el.id,
    asset_id: el.assetId,
    label: el.label,
    url: el.url,
    x: el.x,
    y: el.y,
    z: el.z,
    scale: el.scale,
    rot_x: el.rotX,
    rot_y: el.rotY,
    rot_z: el.rotZ,
    opacity: el.opacity,
    remove_white_bg: el.removeWhiteBg,
    center_window: Boolean(el.centerWindow),
    sway_amplitude: el.swayAmplitude,
    sway_speed: el.swaySpeed,
    float_amplitude: el.floatAmplitude,
    chapter_index: el.chapterIndex,
    sort_order: el.sortOrder,
    visible: el.visible,
  };
}

function mapCameraStopFromDb(row: Record<string, unknown>): CameraStop {
  return {
    id: String(row.id),
    chapterIndex: Number(row.chapter_index),
    title: String(row.title),
    subtitle: String(row.subtitle ?? ''),
    scrollAt: Number(row.scroll_at),
    camX: Number(row.cam_x),
    camY: Number(row.cam_y),
    camZ: Number(row.cam_z),
    lookX: Number(row.look_x),
    lookY: Number(row.look_y),
    lookZ: Number(row.look_z),
  };
}

function mapCameraStopToDb(s: CameraStop): Record<string, unknown> {
  return {
    id: s.id,
    chapter_index: s.chapterIndex,
    title: s.title,
    subtitle: s.subtitle,
    scroll_at: s.scrollAt,
    cam_x: s.camX,
    cam_y: s.camY,
    cam_z: s.camZ,
    look_x: s.lookX,
    look_y: s.lookY,
    look_z: s.lookZ,
  };
}

export const dataService = {
  getBackendMode(): 'supabase' | 'express' {
    return isSupabaseConfigured ? 'supabase' : 'express';
  },

  getCachedInvitationBundle(): InvitationBundle | null {
    return readCachedBundle();
  },

  // =========================================================================
  // AUTHENTICATION
  // =========================================================================
  async getCurrentUser(): Promise<AdminUser | null> {
    if (supabase) {
      const { data } = await supabase.auth.getUser();
      if (!data.user) return null;
      return {
        id: data.user.id,
        name:
          (data.user.user_metadata?.name as string | undefined) ||
          data.user.email?.split('@')[0] ||
          'Admin',
        email: data.user.email || '',
        role: 'admin',
      };
    }
    const res = await apiJson<{ user: AdminUser | null }>('/api/auth/me');
    return res.user;
  },

  async login(email: string, password: string): Promise<AdminUser> {
    if (supabase) {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error || !data.user) {
        const msg = error?.message || '';
        if (/email not confirmed/i.test(msg)) {
          throw new Error(
            'Email Anda belum dikonfirmasi. Buka kotak masuk/spam email untuk klik tautan verifikasi, atau matikan "Confirm email" di Supabase Dashboard > Authentication > Providers > Email.',
          );
        }
        if (/invalid login credentials/i.test(msg)) {
          if (email.toLowerCase() === 'admin@atelierfleur.id') {
            throw new Error(
              'Akun bawaan admin@atelierfleur.id hanya tersedia di mode server lokal. Karena Anda memakai Supabase, silakan buka tab "Daftar Akun Baru" untuk mendaftarkan email Anda sendiri.',
            );
          }
          throw new Error(
            'Email belum terdaftar di proyek Supabase Anda, kata sandi salah, atau email belum dikonfirmasi.',
          );
        }
        throw new Error(msg || 'Gagal login ke Supabase.');
      }
      return {
        id: data.user.id,
        name:
          (data.user.user_metadata?.name as string | undefined) ||
          data.user.email?.split('@')[0] ||
          'Admin',
        email: data.user.email || '',
        role: 'admin',
      };
    }
    const res = await apiJson<{ user: AdminUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    return res.user;
  },

  async register(
    name: string,
    email: string,
    password: string,
  ): Promise<{ user: AdminUser; needsEmailConfirmation: boolean }> {
    if (supabase) {
      const { data: settingsRow } = await supabase
        .from('wedding_settings')
        .select('scene_config')
        .eq('id', 1)
        .maybeSingle();
      const extra =
        (settingsRow?.scene_config as Record<string, unknown> | null) || {};
      const isLocked =
        typeof extra.registrationLocked === 'boolean'
          ? extra.registrationLocked
          : true;
      if (isLocked) {
        throw new Error('Pendaftaran akun admin baru sedang dikunci.');
      }
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          data: { name },
          emailRedirectTo: `${window.location.origin}/admin`,
        },
      });
      if (error || !data.user) {
        const msg = error?.message || '';
        if (/already registered/i.test(msg)) {
          throw new Error(
            'Email ini sudah terdaftar di Supabase. Silakan pindah ke tab "Masuk Admin".',
          );
        }
        throw new Error(msg || 'Gagal mendaftar di Supabase.');
      }
      return {
        user: {
          id: data.user.id,
          name,
          email: data.user.email || email,
          role: 'admin',
        },
        needsEmailConfirmation: !data.session,
      };
    }
    const res = await apiJson<{ user: AdminUser }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ name, email, password }),
    });
    return { user: res.user, needsEmailConfirmation: false };
  },

  async checkSchemaReady(): Promise<boolean> {
    if (!supabase) return true;
    try {
      const { error } = await supabase
        .from('wedding_settings')
        .select('id')
        .limit(1);
      if (error && isMissingTableOrBucketError(error)) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  },

  async logout(): Promise<void> {
    if (supabase) {
      await supabase.auth.signOut();
      return;
    }
    await apiJson('/api/auth/logout', { method: 'POST' });
  },

  // =========================================================================
  // PUBLIC INVITATION DATA
  // =========================================================================
  async getInvitationBundle(): Promise<InvitationBundle> {
    if (supabase) {
      const [settingsRes, elementsRes, stopsRes, wishesRes] = await Promise.all([
        supabase
          .from('wedding_settings')
          .select('*')
          .order('id', { ascending: true })
          .limit(1)
          .maybeSingle(),
        supabase.from('canvas_elements').select('*').order('sort_order', { ascending: true }),
        supabase.from('camera_stops').select('*').order('chapter_index', { ascending: true }),
        supabase.from('wishes').select('*').order('created_at', { ascending: false }),
      ]);

      if (
        isMissingTableOrBucketError(settingsRes.error) ||
        isMissingTableOrBucketError(elementsRes.error) ||
        isMissingTableOrBucketError(stopsRes.error) ||
        isMissingTableOrBucketError(wishesRes.error)
      ) {
        return apiJson<InvitationBundle>('/api/invitation');
      }

      let settingsRow = settingsRes.data as Record<string, unknown> | null;
      let elementRows = elementsRes.data as Array<Record<string, unknown>> | null;
      let stopRows = stopsRes.data as Array<Record<string, unknown>> | null;
      let wishRows = wishesRes.data as Array<Record<string, unknown>> | null;

      // If a stale/expired admin JWT in localStorage caused public read failure, retry cleanly as anon
      if (
        isJwtAuthError(settingsRes.error) ||
        isJwtAuthError(elementsRes.error) ||
        isJwtAuthError(stopsRes.error) ||
        isJwtAuthError(wishesRes.error)
      ) {
        const [anonSettings, anonElements, anonStops, anonWishes] = await Promise.all([
          fetchSupabaseRestAnon<Array<Record<string, unknown>>>(
            'wedding_settings?select=*&order=id.asc&limit=1',
          ),
          fetchSupabaseRestAnon<Array<Record<string, unknown>>>(
            'canvas_elements?select=*&order=sort_order.asc',
          ),
          fetchSupabaseRestAnon<Array<Record<string, unknown>>>(
            'camera_stops?select=*&order=chapter_index.asc',
          ),
          fetchSupabaseRestAnon<Array<Record<string, unknown>>>(
            'wishes?select=*&order=created_at.desc',
          ),
        ]);
        settingsRow = anonSettings[0] ?? null;
        elementRows = anonElements;
        stopRows = anonStops;
        wishRows = anonWishes;
      } else if (settingsRes.error || elementsRes.error || stopsRes.error || wishesRes.error) {
        const firstErr =
          settingsRes.error || elementsRes.error || stopsRes.error || wishesRes.error;
        throw new Error(firstErr?.message || 'Gagal memuat data undangan dari Supabase.');
      }

      const sceneConfig =
        (settingsRow?.scene_config as Record<string, unknown> | null) || null;
      const wishesAlreadySeeded = Boolean(sceneConfig?.wishesSeeded);

      const settings = settingsRow
        ? mapSettingsFromDb(settingsRow)
        : DEFAULT_SETTINGS;
      const elements =
        elementRows && elementRows.length > 0
          ? elementRows.map(mapElementFromDb)
          : DEFAULT_ELEMENTS;
      const cameraStops =
        stopRows && stopRows.length > 0
          ? stopRows.map(mapCameraStopFromDb)
          : DEFAULT_CAMERA_STOPS;
      const wishes: WishEntry[] =
        wishRows && wishRows.length > 0
          ? wishRows.map((w) => ({
              id: String(w.id),
              guestName: String(w.guest_name),
              message: String(w.message),
              createdAt: String(w.created_at),
            }))
          : wishesAlreadySeeded
            ? []
            : DEFAULT_WISHES;

      const bundle = { settings, elements, cameraStops, wishes };
      // Only cache real persisted DB data so default templates never pollute local cache
      if (settingsRow) {
        writeCachedBundle(bundle);
      }
      return bundle;
    }
    const bundle = await apiJson<InvitationBundle>('/api/invitation');
    writeCachedBundle(bundle);
    return bundle;
  },

  async submitRsvp(payload: {
    guestName: string;
    attendance: RsvpEntry['attendance'];
    guestCount: number;
    sessionChoice: RsvpEntry['sessionChoice'];
    message: string;
  }): Promise<{ rsvp: RsvpEntry; wish: WishEntry | null }> {
    if (supabase) {
      const createdAt = new Date().toISOString();
      const { error: rsvpErr } = await supabase.from('rsvps').insert({
        guest_name: payload.guestName,
        attendance: payload.attendance,
        guest_count: payload.guestCount,
        session_choice: payload.sessionChoice,
        message: payload.message,
      });

      if (rsvpErr && isMissingTableOrBucketError(rsvpErr)) {
        return apiJson<{ rsvp: RsvpEntry; wish: WishEntry | null }>('/api/rsvp', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }

      if (rsvpErr) {
        throw new Error(rsvpErr.message || 'Gagal menyimpan RSVP.');
      }

      let wish: WishEntry | null = null;
      const cleanMessage = payload.message.trim();
      if (cleanMessage.length > 0) {
        const { error: wishErr } = await supabase
          .from('wishes')
          .insert({ guest_name: payload.guestName, message: cleanMessage });
        if (!wishErr) {
          wish = {
            id: `wish-local-${Date.now()}`,
            guestName: payload.guestName,
            message: cleanMessage,
            createdAt,
          };
        }
      }

      return {
        rsvp: {
          id: `rsvp-local-${Date.now()}`,
          guestName: payload.guestName,
          attendance: payload.attendance,
          guestCount: payload.guestCount,
          sessionChoice: payload.sessionChoice,
          message: payload.message,
          createdAt,
        },
        wish,
      };
    }

    return apiJson<{ rsvp: RsvpEntry; wish: WishEntry | null }>('/api/rsvp', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async submitWish(guestName: string, message: string): Promise<WishEntry> {
    if (supabase) {
      const createdAt = new Date().toISOString();
      const { error } = await supabase
        .from('wishes')
        .insert({ guest_name: guestName, message });
      if (error && isMissingTableOrBucketError(error)) {
        const res = await apiJson<{ wish: WishEntry }>('/api/wishes', {
          method: 'POST',
          body: JSON.stringify({ guestName, message }),
        });
        return res.wish;
      }
      if (error) {
        throw new Error(error.message || 'Gagal mengirim ucapan.');
      }
      return {
        id: `wish-local-${Date.now()}`,
        guestName,
        message,
        createdAt,
      };
    }
    const res = await apiJson<{ wish: WishEntry }>('/api/wishes', {
      method: 'POST',
      body: JSON.stringify({ guestName, message }),
    });
    return res.wish;
  },

  // =========================================================================
  // ADMIN SETTINGS, ASSETS & 3D CANVAS
  // =========================================================================
  async updateSettings(settings: WeddingSettings): Promise<WeddingSettings> {
    if (supabase) {
      const { data, error } = await supabase
        .from('wedding_settings')
        .upsert(mapSettingsToDb(settings), { onConflict: 'id' })
        .select('*')
        .single();
      if (error && isMissingTableOrBucketError(error)) {
        const res = await adminApiJson<{ settings: WeddingSettings }>(
          '/api/admin/settings',
          {
            method: 'PUT',
            body: JSON.stringify(settings),
          },
        );
        return res.settings;
      }
      if (error || !data) {
        throw new Error(error?.message || 'Gagal menyimpan pengaturan undangan.');
      }
      const mapped = mapSettingsFromDb(data);
      const cached = readCachedBundle();
      if (cached) {
        writeCachedBundle({ ...cached, settings: mapped });
      }
      return mapped;
    }
    const res = await adminApiJson<{ settings: WeddingSettings }>('/api/admin/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    });
    const cached = readCachedBundle();
    if (cached) {
      writeCachedBundle({ ...cached, settings: res.settings });
    }
    return res.settings;
  },

  async patchSceneConfig(
    patch: Record<string, unknown>,
    fallbackSettings: WeddingSettings,
  ): Promise<WeddingSettings> {
    if (supabase) {
      const { data: existing, error: readErr } = await supabase
        .from('wedding_settings')
        .select('*')
        .order('id', { ascending: true })
        .limit(1)
        .maybeSingle();

      if (readErr && isMissingTableOrBucketError(readErr)) {
        return this.updateSettings({ ...fallbackSettings, ...patch });
      }
      if (readErr) {
        throw new Error(readErr.message || 'Gagal membaca pengaturan saat ini.');
      }

      if (existing) {
        const existingCfg =
          (existing.scene_config as Record<string, unknown> | null) || {};
        const { data: updated, error: updateErr } = await supabase
          .from('wedding_settings')
          .update({
            scene_config: { ...existingCfg, ...patch },
          })
          .eq('id', existing.id)
          .select('*')
          .single();
        if (updateErr || !updated) {
          throw new Error(updateErr?.message || 'Gagal memperbarui pengaturan.');
        }
        const mapped = mapSettingsFromDb(updated);
        const cached = readCachedBundle();
        if (cached) {
          writeCachedBundle({ ...cached, settings: mapped });
        }
        return mapped;
      }

      return this.updateSettings({ ...fallbackSettings, ...patch });
    }

    const res = await adminApiJson<{ settings: WeddingSettings }>('/api/admin/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
    const cached = readCachedBundle();
    if (cached) {
      writeCachedBundle({ ...cached, settings: res.settings });
    }
    return res.settings;
  },

  async getAssets(): Promise<MediaAsset[]> {
    if (supabase) {
      const { data, error } = await supabase
        .from('assets')
        .select('*')
        .order('created_at', { ascending: false });
      if (error && isMissingTableOrBucketError(error)) {
        const res = await adminApiJson<{ assets: MediaAsset[] }>('/api/admin/assets');
        return res.assets;
      }
      if (error) {
        throw new Error(error.message);
      }
      const mapped: MediaAsset[] = (data || []).map((a) => ({
        id: String(a.id),
        name: String(a.name),
        category: a.category as AssetCategory,
        url: String(a.url),
        storagePath: a.storage_path ? String(a.storage_path) : undefined,
        hasAlpha: Boolean(a.has_alpha),
        isSystem: Boolean(a.is_system),
        createdAt: String(a.created_at),
      }));
      return mapped.length > 0 ? [...mapped, ...DEFAULT_ASSETS] : DEFAULT_ASSETS;
    }
    const res = await adminApiJson<{ assets: MediaAsset[] }>('/api/admin/assets');
    return res.assets;
  },

  async uploadAsset(
    file: File,
    name: string,
    category: AssetCategory,
  ): Promise<MediaAsset> {
    const preparedFile = await optimizeImageForUpload(file);
    if (supabase) {
      const ext = preparedFile.name.split('.').pop()?.toLowerCase() || 'png';
      const safeName = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
      const storagePath = `elements/${safeName}`;

      const { error: uploadErr } = await supabase.storage
        .from('wedding-assets')
        .upload(storagePath, preparedFile, {
          upsert: false,
          cacheControl: '31536000',
          contentType: preparedFile.type || undefined,
        });

      if (uploadErr && isMissingTableOrBucketError(uploadErr)) {
        const formData = new FormData();
        formData.append('file', preparedFile);
        formData.append('name', name);
        formData.append('category', category);
        const res = await adminApiJson<{ asset: MediaAsset }>('/api/admin/assets/upload', {
          method: 'POST',
          body: formData,
        });
        return res.asset;
      }

      if (uploadErr) {
        throw new Error(uploadErr.message);
      }

      const { data: pubUrl } = supabase.storage
        .from('wedding-assets')
        .getPublicUrl(storagePath);

      const hasAlpha = ext === 'png' || ext === 'webp' || ext === 'svg';

      const { data: row, error: dbErr } = await supabase
        .from('assets')
        .insert({
          name: name.trim() || file.name,
          category,
          url: pubUrl.publicUrl,
          storage_path: storagePath,
          has_alpha: hasAlpha,
          is_system: false,
        })
        .select('*')
        .single();

      if (dbErr && isMissingTableOrBucketError(dbErr)) {
        await supabase.storage.from('wedding-assets').remove([storagePath]).catch(() => {});
        const formData = new FormData();
        formData.append('file', preparedFile);
        formData.append('name', name);
        formData.append('category', category);
        const res = await adminApiJson<{ asset: MediaAsset }>('/api/admin/assets/upload', {
          method: 'POST',
          body: formData,
        });
        return res.asset;
      }

      if (dbErr || !row) {
        throw new Error(dbErr?.message || 'Gagal mencatat metadata aset.');
      }

      return {
        id: String(row.id),
        name: String(row.name),
        category: row.category as AssetCategory,
        url: String(row.url),
        storagePath: row.storage_path ? String(row.storage_path) : undefined,
        hasAlpha: Boolean(row.has_alpha),
        isSystem: false,
        createdAt: String(row.created_at),
      };
    }

    const formData = new FormData();
    formData.append('file', preparedFile);
    formData.append('name', name);
    formData.append('category', category);
    const res = await adminApiJson<{ asset: MediaAsset }>('/api/admin/assets/upload', {
      method: 'POST',
      body: formData,
    });
    return res.asset;
  },

  async uploadMusic(file: File, customTitle?: string): Promise<{ url: string; title: string }> {
    const cleanTitle = (customTitle || '').trim() || file.name.replace(/\.[^.]+$/, '');
    if (supabase) {
      const ext = file.name.split('.').pop()?.toLowerCase() || 'mp3';
      const safeName = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
      const storagePath = `music/${safeName}`;
      const { error: uploadErr } = await supabase.storage
        .from('wedding-assets')
        .upload(storagePath, file, { upsert: false });

      if (!uploadErr) {
        const { data: pubUrl } = supabase.storage
          .from('wedding-assets')
          .getPublicUrl(storagePath);
        return { url: pubUrl.publicUrl, title: cleanTitle };
      }

      if (!isMissingTableOrBucketError(uploadErr)) {
        throw new Error(uploadErr.message);
      }
    }

    const formData = new FormData();
    formData.append('file', file);
    formData.append('title', cleanTitle);
    return adminApiJson<{ url: string; title: string }>('/api/admin/music/upload', {
      method: 'POST',
      body: formData,
    });
  },

  async deleteAsset(asset: MediaAsset): Promise<void> {
    if (supabase && !asset.url.startsWith('/uploads/')) {
      if (asset.storagePath) {
        await supabase.storage
          .from('wedding-assets')
          .remove([asset.storagePath])
          .catch(() => {});
      }
      const { error } = await supabase.from('assets').delete().eq('id', asset.id);
      if (error && isMissingTableOrBucketError(error)) {
        await adminApiJson(`/api/admin/assets/${encodeURIComponent(asset.id)}`, {
          method: 'DELETE',
        });
        return;
      }
      if (error) throw new Error(error.message);
      return;
    }
    await adminApiJson(`/api/admin/assets/${encodeURIComponent(asset.id)}`, {
      method: 'DELETE',
    });
  },

  async saveCanvas(
    elements: CanvasElement[],
    cameraStops: CameraStop[],
  ): Promise<{ elements: CanvasElement[]; cameraStops: CameraStop[] }> {
    if (supabase) {
      const { error: delElErr } = await supabase
        .from('canvas_elements')
        .delete()
        .neq('id', '__none__');
      if (delElErr && isMissingTableOrBucketError(delElErr)) {
        return adminApiJson<{ elements: CanvasElement[]; cameraStops: CameraStop[] }>(
          '/api/admin/canvas',
          {
            method: 'PUT',
            body: JSON.stringify({ elements, cameraStops }),
          },
        );
      }
      if (delElErr) throw new Error(delElErr.message);

      if (elements.length > 0) {
        const { error: elErr } = await supabase
          .from('canvas_elements')
          .insert(elements.map(mapElementToDb));
        if (elErr && isMissingTableOrBucketError(elErr)) {
          return adminApiJson<{ elements: CanvasElement[]; cameraStops: CameraStop[] }>(
            '/api/admin/canvas',
            {
              method: 'PUT',
              body: JSON.stringify({ elements, cameraStops }),
            },
          );
        }
        if (elErr) throw new Error(elErr.message);
      }

      const { error: delStErr } = await supabase
        .from('camera_stops')
        .delete()
        .neq('id', '__none__');
      if (delStErr && isMissingTableOrBucketError(delStErr)) {
        return adminApiJson<{ elements: CanvasElement[]; cameraStops: CameraStop[] }>(
          '/api/admin/canvas',
          {
            method: 'PUT',
            body: JSON.stringify({ elements, cameraStops }),
          },
        );
      }
      if (delStErr) throw new Error(delStErr.message);

      if (cameraStops.length > 0) {
        const { error: stErr } = await supabase
          .from('camera_stops')
          .insert(cameraStops.map(mapCameraStopToDb));
        if (stErr && isMissingTableOrBucketError(stErr)) {
          return adminApiJson<{ elements: CanvasElement[]; cameraStops: CameraStop[] }>(
            '/api/admin/canvas',
            {
              method: 'PUT',
              body: JSON.stringify({ elements, cameraStops }),
            },
          );
        }
        if (stErr) throw new Error(stErr.message);
      }
      const cached = readCachedBundle();
      if (cached) {
        writeCachedBundle({ ...cached, elements, cameraStops });
      }
      return { elements, cameraStops };
    }

    const res = await adminApiJson<{ elements: CanvasElement[]; cameraStops: CameraStop[] }>(
      '/api/admin/canvas',
      {
        method: 'PUT',
        body: JSON.stringify({ elements, cameraStops }),
      },
    );
    const cached = readCachedBundle();
    if (cached) {
      writeCachedBundle({ ...cached, elements: res.elements, cameraStops: res.cameraStops });
    }
    return res;
  },

  async getAdminRsvps(): Promise<{ rsvps: RsvpEntry[]; wishes: WishEntry[] }> {
    if (supabase) {
      const [rsvpRes, wishRes, settingsRes] = await Promise.all([
        supabase.from('rsvps').select('*').order('created_at', { ascending: false }),
        supabase.from('wishes').select('*').order('created_at', { ascending: false }),
        supabase.from('wedding_settings').select('id, scene_config').eq('id', 1).maybeSingle(),
      ]);
      if (
        isMissingTableOrBucketError(rsvpRes.error) ||
        isMissingTableOrBucketError(wishRes.error)
      ) {
        return adminApiJson<{ rsvps: RsvpEntry[]; wishes: WishEntry[] }>('/api/admin/rsvps');
      }

      const sceneCfg =
        (settingsRes.data?.scene_config as Record<string, unknown> | null) || null;
      const alreadySeeded = Boolean(sceneCfg?.wishesSeeded);
      let rsvpRows = rsvpRes.data || [];
      let wishRows = wishRes.data || [];

      // Materialize built-in default RSVPs & Wishes into real Supabase rows once so admin can edit or delete them permanently
      if (!alreadySeeded && rsvpRows.length === 0 && wishRows.length === 0) {
        try {
          const [insertedRsvps, insertedWishes] = await Promise.all([
            supabase
              .from('rsvps')
              .insert(
                DEFAULT_RSVPS.map((r) => ({
                  guest_name: r.guestName,
                  attendance: r.attendance,
                  guest_count: r.guestCount,
                  session_choice: r.sessionChoice,
                  message: r.message,
                  created_at: r.createdAt,
                })),
              )
              .select('*'),
            supabase
              .from('wishes')
              .insert(
                DEFAULT_WISHES.map((w) => ({
                  guest_name: w.guestName,
                  message: w.message,
                  created_at: w.createdAt,
                })),
              )
              .select('*'),
          ]);

          if (insertedRsvps.data && insertedRsvps.data.length > 0) {
            rsvpRows = insertedRsvps.data;
          }
          if (insertedWishes.data && insertedWishes.data.length > 0) {
            wishRows = insertedWishes.data;
          }

          if (settingsRes.data && !settingsRes.error) {
            await supabase
              .from('wedding_settings')
              .update({
                scene_config: { ...(sceneCfg || {}), wishesSeeded: true },
              })
              .eq('id', settingsRes.data.id ?? 1);
          }
        } catch {
          // Non-fatal fallback
        }
      }

      return {
        rsvps: rsvpRows.map((r) => ({
          id: String(r.id),
          guestName: String(r.guest_name),
          attendance: r.attendance as RsvpEntry['attendance'],
          guestCount: Number(r.guest_count),
          sessionChoice: r.session_choice as RsvpEntry['sessionChoice'],
          message: String(r.message ?? ''),
          createdAt: String(r.created_at),
        })),
        wishes: wishRows.map((w) => ({
          id: String(w.id),
          guestName: String(w.guest_name),
          message: String(w.message),
          createdAt: String(w.created_at),
        })),
      };
    }
    return adminApiJson<{ rsvps: RsvpEntry[]; wishes: WishEntry[] }>('/api/admin/rsvps');
  },

  async updateRsvp(
    id: string,
    patch: Partial<
      Pick<RsvpEntry, 'guestName' | 'attendance' | 'guestCount' | 'sessionChoice' | 'message'>
    >,
  ): Promise<RsvpEntry> {
    if (supabase && !id.startsWith('rsvp-')) {
      const dbPatch: Record<string, unknown> = {};
      if (patch.guestName !== undefined) dbPatch.guest_name = patch.guestName;
      if (patch.attendance !== undefined) dbPatch.attendance = patch.attendance;
      if (patch.guestCount !== undefined) dbPatch.guest_count = patch.guestCount;
      if (patch.sessionChoice !== undefined) dbPatch.session_choice = patch.sessionChoice;
      if (patch.message !== undefined) dbPatch.message = patch.message;

      const { data, error } = await supabase
        .from('rsvps')
        .update(dbPatch)
        .eq('id', id)
        .select('*')
        .single();

      if (error && isMissingTableOrBucketError(error)) {
        const res = await adminApiJson<{ rsvp: RsvpEntry }>(
          `/api/admin/rsvps/${encodeURIComponent(id)}`,
          { method: 'PUT', body: JSON.stringify(patch) },
        );
        return res.rsvp;
      }
      if (error || !data) {
        throw new Error(error?.message || 'Gagal memperbarui RSVP.');
      }
      return {
        id: String(data.id),
        guestName: String(data.guest_name),
        attendance: data.attendance as RsvpEntry['attendance'],
        guestCount: Number(data.guest_count),
        sessionChoice: data.session_choice as RsvpEntry['sessionChoice'],
        message: String(data.message ?? ''),
        createdAt: String(data.created_at),
      };
    }

    const res = await adminApiJson<{ rsvp: RsvpEntry }>(
      `/api/admin/rsvps/${encodeURIComponent(id)}`,
      { method: 'PUT', body: JSON.stringify(patch) },
    );
    return res.rsvp;
  },

  async deleteRsvp(id: string): Promise<void> {
    if (supabase && !id.startsWith('rsvp-')) {
      const { error } = await supabase.from('rsvps').delete().eq('id', id);
      if (error && isMissingTableOrBucketError(error)) {
        await adminApiJson(`/api/admin/rsvps/${encodeURIComponent(id)}`, { method: 'DELETE' });
        return;
      }
      if (error) throw new Error(error.message);
      return;
    }
    await adminApiJson(`/api/admin/rsvps/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  async updateWish(
    id: string,
    patch: Partial<Pick<WishEntry, 'guestName' | 'message'>>,
  ): Promise<WishEntry> {
    if (supabase && !id.startsWith('wish-')) {
      const dbPatch: Record<string, unknown> = {};
      if (patch.guestName !== undefined) dbPatch.guest_name = patch.guestName;
      if (patch.message !== undefined) dbPatch.message = patch.message;

      const { data, error } = await supabase
        .from('wishes')
        .update(dbPatch)
        .eq('id', id)
        .select('*')
        .single();

      if (error && isMissingTableOrBucketError(error)) {
        const res = await adminApiJson<{ wish: WishEntry }>(
          `/api/admin/wishes/${encodeURIComponent(id)}`,
          { method: 'PUT', body: JSON.stringify(patch) },
        );
        return res.wish;
      }
      if (error || !data) {
        throw new Error(error?.message || 'Gagal memperbarui ucapan.');
      }
      return {
        id: String(data.id),
        guestName: String(data.guest_name),
        message: String(data.message),
        createdAt: String(data.created_at),
      };
    }

    const res = await adminApiJson<{ wish: WishEntry }>(
      `/api/admin/wishes/${encodeURIComponent(id)}`,
      { method: 'PUT', body: JSON.stringify(patch) },
    );
    return res.wish;
  },

  async deleteWish(id: string): Promise<void> {
    if (supabase && !id.startsWith('wish-')) {
      const { error } = await supabase.from('wishes').delete().eq('id', id);
      if (error && isMissingTableOrBucketError(error)) {
        await adminApiJson(`/api/admin/wishes/${encodeURIComponent(id)}`, { method: 'DELETE' });
        return;
      }
      if (error) throw new Error(error.message);
      return;
    }
    await adminApiJson(`/api/admin/wishes/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  async optimizeExistingCanvasAssets(
    elements: CanvasElement[],
    cameraStops: CameraStop[],
    settings: WeddingSettings,
    onProgress?: (done: number, total: number, detail: string) => void,
  ): Promise<{
    elements: CanvasElement[];
    settings: WeddingSettings;
    beforeBytes: number;
    afterBytes: number;
    optimizedFiles: number;
    dedupedUrls: number;
  }> {
    if (!supabase) {
      throw new Error('Optimasi massal hanya diperlukan saat memakai penyimpanan Supabase.');
    }

    const isSupabaseAssetUrl = (u: string) =>
      Boolean(u && u.includes('/storage/v1/object/public/'));

    const allUrls = new Set<string>();
    for (const el of elements) {
      if (isSupabaseAssetUrl(el.url)) allUrls.add(el.url);
    }
    if (isSupabaseAssetUrl(settings.gateImageUrl)) allUrls.add(settings.gateImageUrl);
    if (isSupabaseAssetUrl(settings.smokeImageUrl)) allUrls.add(settings.smokeImageUrl);

    const uniqueUrls = Array.from(allUrls);
    if (uniqueUrls.length === 0) {
      return {
        elements,
        settings,
        beforeBytes: 0,
        afterBytes: 0,
        optimizedFiles: 0,
        dedupedUrls: 0,
      };
    }

    const urlMap = new Map<string, string>();
    const hashToOptimized = new Map<string, { url: string; size: number }>();
    let beforeBytes = 0;
    let afterBytes = 0;
    let optimizedFiles = 0;
    let dedupedUrls = 0;

    for (let i = 0; i < uniqueUrls.length; i++) {
      const oldUrl = uniqueUrls[i];
      const shortName = oldUrl.split('/').pop() || `asset-${i + 1}`;
      onProgress?.(i + 1, uniqueUrls.length, `Memeriksa ${shortName}...`);

      try {
        const res = await fetch(oldUrl, { mode: 'cors' });
        if (!res.ok) continue;
        const origBlob = await res.blob();
        beforeBytes += origBlob.size;

        let hashKey = `${origBlob.size}`;
        if (typeof crypto !== 'undefined' && crypto.subtle) {
          const buf = await origBlob.arrayBuffer();
          const digest = await crypto.subtle.digest('SHA-256', buf);
          hashKey = Array.from(new Uint8Array(digest))
            .map((b) => b.toString(16).padStart(2, '0'))
            .join('');
        }

        const existingSameContent = hashToOptimized.get(hashKey);
        if (existingSameContent) {
          urlMap.set(oldUrl, existingSameContent.url);
          dedupedUrls += 1;
          continue;
        }

        const { file: compressedFile, changed } = await compressImageBlob(
          origBlob,
          shortName,
          { preserveResolution: true, minSavingsRatio: 0.85 },
        );

        if (!changed || compressedFile.size <= 0) {
          hashToOptimized.set(hashKey, { url: oldUrl, size: origBlob.size });
          afterBytes += origBlob.size;
          continue;
        }

        const ext = compressedFile.name.split('.').pop()?.toLowerCase() || 'webp';
        const storagePath = `elements/opt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.${ext}`;
        const { error: uploadErr } = await supabase.storage
          .from('wedding-assets')
          .upload(storagePath, compressedFile, {
            upsert: false,
            cacheControl: '31536000',
            contentType: compressedFile.type || undefined,
          });

        if (uploadErr) {
          hashToOptimized.set(hashKey, { url: oldUrl, size: origBlob.size });
          afterBytes += origBlob.size;
          continue;
        }

        const { data: pubUrl } = supabase.storage
          .from('wedding-assets')
          .getPublicUrl(storagePath);

        urlMap.set(oldUrl, pubUrl.publicUrl);
        hashToOptimized.set(hashKey, { url: pubUrl.publicUrl, size: compressedFile.size });
        afterBytes += compressedFile.size;
        optimizedFiles += 1;
      } catch {
        // Keep existing URL safely if individual fetch fails
      }
    }

    let nextElements = elements;
    if (urlMap.size > 0) {
      const mappedElements = elements.map((el) => {
        const replacement = urlMap.get(el.url);
        return replacement ? { ...el, url: replacement } : el;
      });
      const saved = await this.saveCanvas(mappedElements, cameraStops);
      nextElements = saved.elements;
    }

    let nextSettings = settings;
    const gateReplacement = urlMap.get(settings.gateImageUrl);
    const smokeReplacement = urlMap.get(settings.smokeImageUrl);
    if (gateReplacement || smokeReplacement) {
      nextSettings = await this.patchSceneConfig(
        {
          ...(gateReplacement ? { gateImageUrl: gateReplacement } : {}),
          ...(smokeReplacement ? { smokeImageUrl: smokeReplacement } : {}),
        },
        settings,
      );
    }

    return {
      elements: nextElements,
      settings: nextSettings,
      beforeBytes,
      afterBytes,
      optimizedFiles,
      dedupedUrls,
    };
  },
};
