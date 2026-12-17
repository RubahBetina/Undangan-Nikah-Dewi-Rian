import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { GuestInvitation } from './components/GuestInvitation.tsx';
import {
  DEFAULT_CAMERA_STOPS,
  DEFAULT_ELEMENTS,
  DEFAULT_SETTINGS,
  DEFAULT_WISHES,
} from './data/defaultSeed.ts';

const AdminDashboard = lazy(() =>
  import('./components/AdminDashboard.tsx').then((m) => ({
    default: m.AdminDashboard,
  })),
);
import { dataService } from './services/dataService.ts';
import type { InvitationBundle, WishEntry } from './types/wedding.ts';

function isAdminRoute(): boolean {
  const path = window.location.pathname.replace(/\/+$/, '');
  const hash = window.location.hash.replace(/\/+$/, '');
  return path === '/admin' || hash === '#/admin';
}

export default function App() {
  const [adminRoute, setAdminRoute] = useState<boolean>(() => isAdminRoute());
  const [initialCache] = useState<InvitationBundle | null>(() =>
    dataService.getCachedInvitationBundle(),
  );
  const [bundle, setBundle] = useState<InvitationBundle>(
    () =>
      initialCache ?? {
        settings: DEFAULT_SETTINGS,
        elements: DEFAULT_ELEMENTS,
        cameraStops: DEFAULT_CAMERA_STOPS,
        wishes: DEFAULT_WISHES,
      },
  );
  const [loaded, setLoaded] = useState<boolean>(() => Boolean(initialCache));
  const [hasVerifiedData, setHasVerifiedData] = useState<boolean>(() =>
    Boolean(initialCache),
  );
  const [loadError, setLoadError] = useState<string | null>(null);

  const guestNameFromUrl = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('to')?.trim() || '';
  }, []);

  const navigateToAdmin = useCallback(() => {
    window.history.pushState({}, '', '/admin');
    setAdminRoute(true);
    window.scrollTo({ top: 0 });
  }, []);

  useEffect(() => {
    const syncRoute = () => setAdminRoute(isAdminRoute());
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        if (isAdminRoute()) {
          window.history.pushState({}, '', '/');
          setAdminRoute(false);
        } else {
          navigateToAdmin();
        }
      }
    };
    window.addEventListener('popstate', syncRoute);
    window.addEventListener('hashchange', syncRoute);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('popstate', syncRoute);
      window.removeEventListener('hashchange', syncRoute);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [navigateToAdmin]);

  const loadBundle = useCallback(() => {
    let active = true;
    setLoadError(null);
    dataService
      .getInvitationBundle()
      .then((data) => {
        if (!active) return;
        setBundle((prev) => {
          const sameElements =
            JSON.stringify(prev.elements) === JSON.stringify(data.elements);
          const sameStops =
            JSON.stringify(prev.cameraStops) === JSON.stringify(data.cameraStops);
          return {
            settings: data.settings,
            elements: sameElements ? prev.elements : data.elements,
            cameraStops: sameStops ? prev.cameraStops : data.cameraStops,
            wishes: data.wishes,
          };
        });
        setHasVerifiedData(true);
        setLoadError(null);
      })
      .catch((err) => {
        if (!active) return;
        setLoadError(
          err instanceof Error ? err.message : 'Gagal memuat data undangan dari server.',
        );
      })
      .finally(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    return loadBundle();
  }, [loadBundle]);

  const handleWishAdded = (wish: WishEntry) => {
    setBundle((prev) => ({
      ...prev,
      wishes: [wish, ...prev.wishes],
    }));
  };

  if (!loaded) {
    return (
      <div className="min-h-screen bg-[#FBF8F6] flex flex-col items-center justify-center px-6 text-center select-none">
        <div className="w-8 h-8 rounded-full border-2 border-[#E7C6CE] border-t-[#C47D8E] animate-spin mb-4" />
        {guestNameFromUrl && (
          <p className="font-display text-lg italic text-[#6E5D63] mb-1">
            Kepada Yth. {guestNameFromUrl}
          </p>
        )}
        <p className="text-xs tracking-[0.18em] uppercase text-[#8F4A5B] font-medium">
          Mempersiapkan Undangan...
        </p>
      </div>
    );
  }

  if (adminRoute) {
    return (
      <Suspense
        fallback={
          <div className="min-h-screen bg-[#FBF8F6] flex flex-col items-center justify-center px-6 text-center select-none">
            <div className="w-8 h-8 rounded-full border-2 border-[#E7C6CE] border-t-[#C47D8E] animate-spin mb-4" />
            <p className="text-xs tracking-[0.18em] uppercase text-[#8F4A5B] font-medium">
              Membuka Studio Admin...
            </p>
          </div>
        }
      >
        <AdminDashboard
          bundle={bundle}
          onBundleChange={(next) => {
            setBundle(next);
            setHasVerifiedData(true);
            setLoadError(null);
          }}
          bundleLoadError={!hasVerifiedData ? loadError : null}
          onRetryBundle={() => {
            setLoaded(false);
            loadBundle();
          }}
        />
      </Suspense>
    );
  }

  if (!hasVerifiedData && loadError) {
    return (
      <div className="min-h-screen bg-[#FBF8F6] flex flex-col items-center justify-center px-6 text-center">
        <div className="max-w-md rounded-2xl border border-[#E6DFDB] bg-white p-7 space-y-4">
          <h1 className="font-display text-2xl font-medium text-[#3A2D32]">
            Undangan Belum Dapat Dimuat
          </h1>
          <p className="text-xs text-[#6E5D63] leading-relaxed">{loadError}</p>
          <button
            type="button"
            onClick={() => {
              setLoaded(false);
              loadBundle();
            }}
            className="inline-flex items-center justify-center rounded-xl bg-[#C47D8E] px-5 py-2.5 text-xs font-medium text-white hover:bg-[#B46B7D] transition-colors cursor-pointer"
          >
            Muat Ulang Undangan
          </button>
        </div>
      </div>
    );
  }

  return (
    <GuestInvitation
      bundle={bundle}
      bundleReady={loaded}
      onWishAdded={handleWishAdded}
      onSecretAdminTrigger={navigateToAdmin}
    />
  );
}
