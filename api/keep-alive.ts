interface SimpleReq {
  method?: string;
}

interface SimpleRes {
  statusCode: number;
  setHeader: (name: string, value: string) => void;
  end: (body?: string) => void;
}

function normalizeOrigin(raw: string | undefined): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    return new URL(withProto).origin;
  } catch {
    return trimmed.replace(/\/+(rest|auth|storage)\/v1.*$/i, '').replace(/\/+$/, '');
  }
}

export default async function handler(req: SimpleReq, res: SimpleRes): Promise<void> {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method && req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.end(JSON.stringify({ ok: false, error: 'Method not allowed' }));
    return;
  }

  const supaUrl = normalizeOrigin(
    process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL,
  );
  const supaKey = (
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    ''
  ).trim();

  if (!supaUrl || !supaKey) {
    res.statusCode = 200;
    res.end(
      JSON.stringify({
        ok: false,
        skipped: true,
        reason: 'VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY belum terpasang.',
      }),
    );
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const pingRes = await fetch(
      `${supaUrl}/rest/v1/wedding_settings?select=id&limit=1`,
      {
        method: 'GET',
        signal: controller.signal,
        headers: {
          apikey: supaKey,
          Authorization: `Bearer ${supaKey}`,
          Accept: 'application/json',
        },
      },
    );

    res.statusCode = pingRes.ok ? 200 : 502;
    res.end(
      JSON.stringify({
        ok: pingRes.ok,
        status: pingRes.status,
        pingedAt: new Date().toISOString(),
      }),
    );
  } catch (err) {
    res.statusCode = 502;
    res.end(
      JSON.stringify({
        ok: false,
        error: err instanceof Error ? err.message : 'Ping Supabase gagal.',
      }),
    );
  } finally {
    clearTimeout(timer);
  }
}
