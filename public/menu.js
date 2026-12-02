// ================================================================
// ЧАСТЬ 1: ЯДРО (КЭШ, СРЕДА, API, ТЕХРЕЖИМ, HEARTBEAT, MAIN)
// ================================================================
const LOCAL_JS_VERSION = '2026.11.30-v19';
const CACHE_TTL_MS = 120000;

const AppCache = (() => {
    const mem = Object.create(null);

    const safeGet = (storage, key) => {
        try { return storage.getItem(key); } catch { return null; }
    };
    const safeSet = (storage, key, val) => {
        try { storage.setItem(key, val); return true; } catch { return false; }
    };
    const safeDel = (storage, key) => {
        try { storage.removeItem(key); } catch {}
    };

    const DATA_KEYS = [
        'cache_bootstrap', 'session_bootstrap',
        'shop_items_cache', 'session_shop_items',
        'hl_menu_session_loaded', 'hl_menu_sync_ts'
    ];

    function clearData() {
        DATA_KEYS.forEach(k => {
            delete mem[k];
            delete mem['json:' + k];
            safeDel(sessionStorage, k);
            safeDel(localStorage, k);
        });
    }

    function syncVersion(serverVersion = null) {
        const target = serverVersion ? `${LOCAL_JS_VERSION}|${serverVersion}` : null;
        if (!target) {
            const localStored = safeGet(localStorage, 'hl_js_ver') || safeGet(sessionStorage, 'hl_js_ver');
            if (localStored !== LOCAL_JS_VERSION) {
                clearData();
                safeSet(localStorage, 'hl_js_ver', LOCAL_JS_VERSION);
                safeSet(sessionStorage, 'hl_js_ver', LOCAL_JS_VERSION);
                return true;
            }
            return false;
        }
        const stored = safeGet(localStorage, 'hl_app_ver') || safeGet(sessionStorage, 'hl_app_ver');
        if (stored !== target) {
            clearData();
            safeSet(localStorage, 'hl_app_ver', target);
            safeSet(sessionStorage, 'hl_app_ver', target);
            return true;
        }
        return false;
    }

    syncVersion(null);

    return {
        clearData,
        syncVersion,
        getRaw(key, scope = 'local') {
            if (mem[key] !== undefined) return mem[key];
            const val = scope === 'session'
                ? safeGet(sessionStorage, key)
                : (safeGet(localStorage, key) ?? safeGet(sessionStorage, key));
            if (val !== null) mem[key] = val;
            return val;
        },
        setRaw(key, val, scope = 'local') {
            mem[key] = val;
            if (scope === 'session') safeSet(sessionStorage, key, val);
            else if (scope === 'both') { safeSet(sessionStorage, key, val); safeSet(localStorage, key, val); }
            else safeSet(localStorage, key, val);
        },
        remove(key) {
            delete mem[key];
            delete mem['json:' + key];
            safeDel(sessionStorage, key);
            safeDel(localStorage, key);
        },
        getJSON(key, fallback = null) {
            if (mem['json:' + key] !== undefined) return mem['json:' + key];
            const raw = safeGet(sessionStorage, key) ?? safeGet(localStorage, key);
            if (!raw) return fallback;
            try {
                const parsed = JSON.parse(raw);
                mem['json:' + key] = parsed;
                return parsed;
            } catch {
                return fallback;
            }
        },
        setJSON(key, data, mirrorKey = null) {
            mem['json:' + key] = data;
            if (mirrorKey) mem['json:' + mirrorKey] = data;
            try {
                const str = JSON.stringify(data);
                safeSet(sessionStorage, mirrorKey || key, str);
                safeSet(localStorage, key, str);
            } catch {
                safeDel(localStorage, 'shop_items_cache');
                try { safeSet(sessionStorage, mirrorKey || key, JSON.stringify(data)); } catch {}
            }
        },
        getBootstrap() {
            return this.getJSON('session_bootstrap') || this.getJSON('cache_bootstrap');
        },
        setBootstrap(data) {
            if (!data || typeof data !== 'object') return;
            data._ts = Date.now();
            this.setJSON('cache_bootstrap', data, 'session_bootstrap');
            safeSet(sessionStorage, 'hl_menu_session_loaded', 'true');
            safeSet(sessionStorage, 'hl_menu_sync_ts', String(data._ts));
        },
        getShopAll() {
            return this.getJSON('session_shop_items') || this.getJSON('shop_items_cache') || {};
        },
        setShopCategory(catId, items) {
            const all = { ...this.getShopAll(), [catId]: items };
            this.setJSON('shop_items_cache', all, 'session_shop_items');
        }
    };
})();

// ================================================================
// 1. ИНИЦИАЛИЗАЦИЯ И ДЕТЕКТОР СРЕДЫ (TG / VK / WEB)
// ================================================================
console.log("📡 [DETECTOR] Текущий режим:", window.isVk ? "ВКонтакте" : "Telegram/Web");

(function initDeviceIdentifier() {
    if (!AppCache.getRaw('frontend_device_id')) {
        const uuid = typeof crypto?.randomUUID === 'function'
            ? crypto.randomUUID()
            : 'dev_' + Math.random().toString(36).slice(2, 15) + Math.random().toString(36).slice(2, 15);
        AppCache.setRaw('frontend_device_id', uuid, 'both');
    }
})();

(function catchWebTwitchToken() {
    try {
        const webToken = new URLSearchParams(window.location.search).get('web_token');
        if (webToken) {
            AppCache.setRaw('tg_web_auth_token', webToken, 'local');
            AppCache.clearData();
            window.history.replaceState({}, document.title, window.location.pathname);
        }
    } catch (e) {
        console.error("Ошибка перехвата токена:", e);
    }
})();

window.AppEnv = {
    isTelegramApp: false,
    isVkApp: false,
    isWebBrowser: false,
    deviceType: 'pc',
    osPlatform: 'unknown',
    savedInitData: ''
};

function detectEnvironmentSync() {
    const ua = navigator.userAgent || navigator.vendor || window.opera || '';
    const hash = window.location.hash || '';
    const search = window.location.search || '';
    const isMobileUA = /android|ipad|iphone|ipod/i.test(ua);

    // Сносим старый вечный бэкап initData, который ломал авторизацию и проверку чата
    try { localStorage.removeItem('hatelavka_tg_init_data_backup'); } catch {}

    if (window.isVk || search.includes('vk_app_id=') || search.includes('vk_user_id=')) {
        window.isVk = true;
        Object.assign(window.AppEnv, {
            isVkApp: true, isTelegramApp: false, isWebBrowser: false,
            osPlatform: isMobileUA ? 'mobile' : 'vk',
            deviceType: isMobileUA ? 'mobile' : 'pc'
        });
        return window.AppEnv;
    }

    const tg = window.Telegram?.WebApp;
    const tgPlatform = tg?.platform || 'unknown';

    let tgSessionInitData = '';
    let tgSessionPlatform = '';
    try {
        const rawInit = sessionStorage.getItem('__telegram__initParams');
        if (rawInit) {
            const parsed = JSON.parse(rawInit);
            tgSessionInitData = parsed.tgWebAppData || '';
            tgSessionPlatform = parsed.tgWebAppPlatform || '';
        }
    } catch {}

    if (!tgSessionInitData && hash.includes('tgWebAppData=')) {
        try {
            const hp = new URLSearchParams(hash.replace(/^#/, ''));
            tgSessionInitData = hp.get('tgWebAppData') || '';
            if (!tgSessionPlatform) tgSessionPlatform = hp.get('tgWebAppPlatform') || '';
        } catch {}
    }

    const hasNativeTgBridge = Boolean(
        typeof window.TelegramWebviewProxy !== 'undefined' ||
        typeof window.TelegramWebview !== 'undefined' ||
        typeof window.TelegramWebviewProxyProto !== 'undefined' ||
        window.webkit?.messageHandlers?.performAction ||
        (window.external && typeof window.external.notify === 'function') ||
        hash.includes('tgWebAppData=') ||
        hash.includes('tgWebAppVersion=') ||
        search.includes('tgWebAppStartParam=') ||
        AppCache.getRaw('__telegram__initParams', 'session') !== null ||
        AppCache.getRaw('hatelavka_is_tg_session', 'session') === 'true' ||
        (AppCache.getRaw('hatelavka_ever_had_tg') === 'true' && /; wv\)/i.test(ua))
    );

    // Только свежие данные текущей сессии (без протухшего localStorage)
    const sessionInitData = AppCache.getRaw('hatelavka_tg_init_data', 'session') || '';
    const finalInitData = tg?.initData || tgSessionInitData || sessionInitData || '';
    if (finalInitData) {
        AppCache.setRaw('hatelavka_tg_init_data', finalInitData, 'session');
        window.AppEnv.savedInitData = finalInitData;
    }

    const effectiveTgPlatform = (tgPlatform !== 'unknown' ? tgPlatform : tgSessionPlatform) || 'unknown';
    const validTgPlatforms = ['ios', 'android', 'android_x', 'tdesktop', 'macos', 'unigram', 'weba', 'webk', 'web'];
    const hasValidTgPlatform = validTgPlatforms.includes(effectiveTgPlatform) && Boolean(finalInitData || hasNativeTgBridge);
    const isAndroidWebView = /Android.*(;\s*wv\)|Version\/\d+\.\d+\s+Chrome\/)/i.test(ua) && !window.isVk;
    const hasTgUserAgent = /Telegram/i.test(ua) || isAndroidWebView;

    if (finalInitData.length > 0 || hasNativeTgBridge || hasValidTgPlatform || hasTgUserAgent) {
        AppCache.setRaw('hatelavka_is_tg_session', 'true', 'session');
        if (finalInitData.length > 0 || hasNativeTgBridge) {
            AppCache.setRaw('hatelavka_ever_had_tg', 'true', 'local');
        }
        window.AppEnv.isTelegramApp = true;
        window.AppEnv.isWebBrowser = false;
        window.AppEnv.osPlatform = effectiveTgPlatform !== 'unknown'
            ? effectiveTgPlatform
            : (/iphone|ipad|ipod/i.test(ua) ? 'ios' : (/android/i.test(ua) ? 'android' : 'tdesktop'));
        window.AppEnv.deviceType = (['ios', 'android', 'android_x'].includes(window.AppEnv.osPlatform) || isMobileUA) ? 'mobile' : 'pc';

        if (document.body) {
            document.body.classList.remove('browser-mode');
            document.body.classList.add('tg-mode');
        }
        document.getElementById('web-auth-modal')?.remove();
    } else {
        Object.assign(window.AppEnv, {
            isTelegramApp: false, isWebBrowser: true, osPlatform: 'web',
            deviceType: isMobileUA ? 'mobile' : 'pc'
        });
    }

    return window.AppEnv;
}

detectEnvironmentSync();

function getPlatformType() {
    return window.AppEnv.deviceType || (/android|ipad|iphone|ipod/i.test(navigator.userAgent || '') ? 'mobile' : 'pc');
}

function getAuthPayload() {
    const env = detectEnvironmentSync();
    if (env.isVkApp) {
        return { initData: window.vkParams || '', platform: 'vk', platform_type: env.deviceType };
    }
    if (env.isTelegramApp) {
        const tgData = window.Telegram?.WebApp?.initData || env.savedInitData || AppCache.getRaw('hatelavka_tg_init_data', 'session') || '';
        return { initData: tgData, platform: 'tg', platform_type: env.deviceType };
    }
    return { initData: AppCache.getRaw('tg_web_auth_token') || '', platform: 'web', platform_type: env.deviceType };
}

async function fetchVkParamsFromBridge() {
    return new Promise((resolve) => {
        if (typeof vkBridge !== 'undefined') {
            vkBridge.send("VKWebAppGetConfig").then(resolve).catch(resolve);
        } else resolve();
    });
}

// ================================================================
// 2. ГЛОБАЛЬНЫЕ ССЫЛКИ DOM, СОСТОЯНИЕ И УТИЛИТЫ
// ================================================================
const dom = {
    loaderOverlay: document.getElementById('loader-overlay'),
    loadingText: document.getElementById('loading-text'),
    loadingBarFill: document.getElementById('loading-bar-fill'),
    mainContent: document.getElementById('main-content'),
    fullName: document.getElementById('fullName'),
    navAdmin: document.getElementById('nav-admin'),
    viewDashboard: document.getElementById('view-dashboard'),
    viewShop: document.getElementById('view-shop'),
    giftContainer: document.getElementById('gift-container'),
    giftIconBtn: document.getElementById('gift-icon-btn'),
    giftModalOverlay: document.getElementById('gift-modal-overlay'),
    giftOpenBtn: document.getElementById('gift-open-btn'),
    giftCloseBtn: document.getElementById('gift-close-btn'),
    giftContentInitial: document.getElementById('gift-content-initial'),
    giftContentResult: document.getElementById('gift-content-result'),
    giftResultTitle: document.getElementById('gift-result-title'),
    giftResultText: document.getElementById('gift-result-text'),
    giftResultIcon: document.getElementById('gift-result-icon'),
    giftPromoBlock: document.getElementById('gift-promo-block'),
    giftPromoCode: document.getElementById('gift-promo-code'),
    tutorialOverlay: document.getElementById('tutorial-overlay'),
    tutorialModal: document.getElementById('tutorial-modal'),
    tutorialTitle: document.getElementById('tutorial-title'),
    tutorialText: document.getElementById('tutorial-text'),
    tutorialStepCounter: document.getElementById('tutorial-step-counter'),
    tutorialNextBtn: document.getElementById('tutorial-next-btn'),
    tutorialSkipBtn: document.getElementById('tutorial-skip-btn'),
    weeklyGoalsContainer: document.getElementById('weekly-goals-container-placeholder'),
    weeklyGoalsTrigger: document.getElementById('weekly-goals-trigger'),
    weeklyGoalsBadge: document.getElementById('weekly-goals-badge'),
    weeklyModalOverlay: document.getElementById('weekly-modal-overlay'),
    weeklyModalCloseBtn: document.getElementById('weekly-modal-close-btn'),
    weeklyGoalsListContainer: document.getElementById('weekly-goals-list-container'),
    weeklyModalCounter: document.getElementById('weekly-modal-counter')
};

let userData = {};
let allQuests = [];
let heartbeatInterval = null;
let lastHeartbeatTs = 0;
let bonusGiftEnabled = false;
let cachedP2PCases = [];
let itemsCache = {};
let isShopLoaded = false;
let currentSlideIndex = 0;
let slideInterval = null;
let sliderAbortController = null;
let lastSliderSignature = '';

window.coinsPurchasesEnabled = true;
window.activeFreeCases = [];
window.currentCategoryId = 2716312;
window.caseUpgradeRulesMap = {};
window.activeCaseUpgrade = null;
window.isSmartFilterActive = false;

function escapeHTML(str) {
    if (typeof str !== 'string') return str;
    return str.replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
}

function hexToRgb(hex, fallback = '255, 215, 0') {
    const res = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || '');
    return res ? `${parseInt(res[1], 16)}, ${parseInt(res[2], 16)}, ${parseInt(res[3], 16)}` : fallback;
}

function declOfNum(number, titles) {
    const n = Math.abs(Number(number) || 0);
    const cases = [2, 0, 1, 1, 1, 2];
    return titles[(n % 100 > 4 && n % 100 < 20) ? 2 : cases[(n % 10 < 5) ? n % 10 : 5]];
}

function lockAppScroll() {
    document.body.classList.add('no-scroll');
    dom.mainContent?.classList.add('no-scroll');
}

function unlockAppScroll() {
    document.body.classList.remove('no-scroll');
    dom.mainContent?.classList.remove('no-scroll');
}

function updateLoading(percent, label = null) {
    const p = Math.max(0, Math.min(100, Math.floor(percent)));
    if (dom.loadingText) {
        dom.loadingText.textContent = label ? `${label} ${p}%` : `${p}%`;
    }
    if (dom.loadingBarFill) {
        dom.loadingBarFill.style.width = p + '%';
    }
}

function collectAllBootImages(bootstrapData, shopData) {
    const urls = new Set(['/static/4.webp']);

    if (bootstrapData) {
        // Аватарка
        if (bootstrapData.user?.photo_url) urls.add(bootstrapData.user.photo_url);

        /// Баннеры событий в верхнем слайдере (качаем только те, что реально есть в HTML)
        const m = bootstrapData.menu || {};
        const isAdmin = Boolean(bootstrapData.user?.is_admin);
        const addSlideImg = (eventId, enabled, url) => {
            if ((enabled || isAdmin) && url && document.querySelector(`[data-event="${eventId}"]`)) {
                urls.add(url);
            }
        };
        addSlideImg('skin_race', m.skin_race_enabled, m.menu_banner_url);
        addSlideImg('auction', m.auction_enabled, m.auction_banner_url || m.auction_slide_data?.image_url);
        addSlideImg('checkpoint', m.checkpoint_enabled || bootstrapData.user?.is_checkpoint_globally_enabled, m.checkpoint_banner_url);
        addSlideImg('cauldron', bootstrapData.cauldron?.is_visible_to_users, bootstrapData.cauldron?.banner_image_url);

        // Промо-баннеры
        if (Array.isArray(bootstrapData.promo_banners)) {
            bootstrapData.promo_banners.forEach(b => {
                urls.add(b.image_url || (b.type === 'partner' ? '/static/topskin-banner_menu.webp' : '/static/hatelavka-banner_menu.webp'));
            });
        }

        // Активный аукцион
        const auctions = bootstrapData.auctions || bootstrapData.active_auctions || [];
        const activeAuction = Array.isArray(auctions) ? auctions.find(a => !a.ended_at) : null;
        if (activeAuction?.image_url) urls.add(activeAuction.image_url);

        // Активные розыгрыши (первые 5, которые рисуются в слайдере)
        const raffles = Array.isArray(bootstrapData.raffles)
            ? bootstrapData.raffles.filter(r => r.status === 'active').slice(0, 5)
            : [];
        raffles.forEach(r => {
            const img = r.settings?.card_image || r.settings?.prize_image;
            if (img) urls.add(img);
        });
    }

    // Все видимые кейсы и папки в магазине (скрытые секретные без купона не качаем)
    if (Array.isArray(shopData)) {
        const activeCases = (bootstrapData?.my_active_cases || []).map(c =>
            (typeof c === 'string' ? c : (c?.target_case_name || '')).trim().toLowerCase()
        );
        const upgTag = String(bootstrapData?.active_case_upgrade?.current_case_tag || '').trim().toLowerCase();

        shopData.forEach(item => {
            const nameLow = String(item?.name || '').trim().toLowerCase();
            if (item?.is_secret && !activeCases.includes(nameLow) && nameLow !== upgTag) return;
            const url = item?.image_url;
            if (url) urls.add(url);
        });
    }

    return Array.from(urls).filter(Boolean);
}

const BootProfiler = (() => {
    const jsStartMs = performance.now();
    const marks = [];
    const imageStats = [];
    let reported = false;

    const fmt = (ms) => `${Math.round(ms)} мс`;
    const badge = (ms) => (ms >= 1500 ? '🔴' : ms >= 500 ? '🟡' : '🟢');

    function record(step, startMs, endMs, extra = '') {
        const dur = Math.max(0, endMs - startMs);
        marks.push({
            'Статус': badge(dur),
            'Этап': step,
            'Время': fmt(dur),
            'От старта': fmt(endMs),
            'Детали': extra,
            _dur: dur
        });
        return dur;
    }

    async function track(step, promiseOrFn, getExtra = null) {
        const start = performance.now();
        try {
            const res = typeof promiseOrFn === 'function' ? await promiseOrFn() : await promiseOrFn;
            const extra = typeof getExtra === 'function' ? getExtra(res) : (getExtra || '');
            record(step, start, performance.now(), extra);
            return res;
        } catch (err) {
            record(step, start, performance.now(), `❌ ${err?.message || 'error'}`);
            throw err;
        }
    }

    function addImageStat(url, ms, status) {
        imageStats.push({ url, ms: Math.round(ms), status });
    }

    function report(mode = 'cold') {
        if (reported) return;
        reported = true;

        const totalMs = performance.now();
        const rows = [
            {
                'Статус': badge(jsStartMs),
                'Этап': '0. До старта menu.js (HTML + TG SDK + CSS/JS)',
                'Время': fmt(jsStartMs),
                'От старта': fmt(jsStartMs),
                'Детали': 'Загрузка ресурсов до запуска скрипта'
            },
            ...marks.map(({ _dur, ...row }) => row)
        ];

        const slowest = [...marks].sort((a, b) => b._dur - a._dur)[0];

        console.group(`⏱ [BOOT PROFILER] ${mode.toUpperCase()} | Всего: ${fmt(totalMs)}`);
        console.table(rows);

        if (slowest) {
            console.log(
                `%c🐌 Главный тормоз: ${slowest['Этап']} — ${slowest['Время']}${slowest['Детали'] ? ' (' + slowest['Детали'] + ')' : ''}`,
                'color:#fbbf24;font-weight:bold;font-size:12px;'
            );
        }

        if (imageStats.length) {
            const badCount = imageStats.filter(i => i.status !== 'ok').length;
            const topSlow = [...imageStats]
                .sort((a, b) => b.ms - a.ms)
                .slice(0, 7)
                .map(i => ({
                    'Статус': i.status === 'ok' ? badge(i.ms) : `❌ ${i.status}`,
                    'Время': fmt(i.ms),
                    'Картинка': i.url.length > 75 ? '...' + i.url.slice(-72) : i.url
                }));
            console.log(`🖼️ Картинки (${imageStats.length} шт., ошибок/таймаутов: ${badCount}) — ТОП долгих:`);
            console.table(topSlow);
        }

        console.groupEnd();
        window.__bootReport = { mode, totalMs: Math.round(totalMs), jsStartMs: Math.round(jsStartMs), marks, imageStats };
    }

    return { record, track, addImageStat, report };
})();

function formatInspectImgUrl(url, size = '360fx360f') {
    if (!url) return '';
    const clean = String(url).trim();
    if (clean.includes('steamstatic.com') || clean.includes('akamaihd.net')) {
        return clean
            .replace('steamcommunity-a.akamaihd.net', 'community.cloudflare.steamstatic.com')
            .replace('community.akamai.steamstatic.com', 'community.cloudflare.steamstatic.com')
            .replace(/\/\d+f?x\d+f?(?=\/?$)/i, '')
            .replace(/\/+$/, '') + `/${size}`;
    }
    return clean;
}

function preloadImages(
    urls,
    {
        timeoutMs = 6000,
        perImageTimeoutMs = 2500,
        concurrency = 4,
        referrerPolicy = '',
        onProgress = null,
        onItemDone = null
    } = {}
) {
    const list = Array.from(new Set((urls || []).filter(Boolean)));
    if (!list.length) return Promise.resolve({ done: 0, total: 0, timedOut: [] });

    let done = 0;
    let cursor = 0;
    let abortedAll = false;
    const total = list.length;
    const activeImgs = new Map();

    const loadOne = (url) => new Promise((resolve) => {
        if (abortedAll) return resolve();

        const start = performance.now();
        const img = new Image();
        if (referrerPolicy) img.referrerPolicy = referrerPolicy;
        activeImgs.set(url, { img, start });

        let finished = false;
        let itemTimer = null;

        const finish = (status = 'ok') => {
            if (finished) return;
            finished = true;
            if (itemTimer) clearTimeout(itemTimer);
            activeImgs.delete(url);

            if (status === 'timeout') {
                img.onload = img.onerror = null;
                img.src = ''; // освобождаем слот соединения
            }

            done++;
            if (!abortedAll) {
                onItemDone?.(url, performance.now() - start, status);
                onProgress?.(done, total);
            }
            resolve();
        };

        if (perImageTimeoutMs > 0) {
            itemTimer = setTimeout(() => finish('timeout'), perImageTimeoutMs);
        }

        img.onload = () => finish('ok');
        img.onerror = () => finish('error');
        img.src = url;

        if (img.complete && img.naturalWidth > 0) finish('ok');
    });

    const workersCount = Math.max(1, Math.min(concurrency, list.length));
    const workers = Array.from({ length: workersCount }, async () => {
        while (!abortedAll && cursor < list.length) {
            const url = list[cursor++];
            await loadOne(url);
        }
    });

    const allPromise = Promise.all(workers).then(() => ({ done, total, timedOut: [] }));
    if (!timeoutMs) return allPromise;

    return Promise.race([
        allPromise,
        new Promise((resolve) => setTimeout(() => {
            abortedAll = true;
            const timedOut = [];
            activeImgs.forEach(({ img, start }, url) => {
                timedOut.push(url);
                img.onload = img.onerror = null;
                img.src = '';
                onItemDone?.(url, performance.now() - start, 'timeout');
            });
            activeImgs.clear();
            resolve({ done, total, timedOut });
        }, timeoutMs))
    ]);
}

function getMyUserIdStr() {
    return String(window.Telegram?.WebApp?.initDataUnsafe?.user?.id || userData?.telegram_id || userData?.id || '');
}

function getAvailableCouponsForCase(itemName) {
    const target = (itemName || '').trim().toLowerCase();
    const myId = getMyUserIdStr();
    const coupons = (window.activeFreeCases || []).filter(c => {
        if (typeof c === 'string') return c.trim().toLowerCase() === target;
        if (!c || typeof c !== 'object') return false;
        if ((c.target_case_name || '').trim().toLowerCase() !== target) return false;
        const activatedBy = Array.isArray(c.activated_by_ids) ? c.activated_by_ids.map(String) : [];
        const usedBy = Array.isArray(c.used_by_ids) ? c.used_by_ids.map(String) : [];
        return (activatedBy.includes(myId) || String(c.assigned_to) === myId) && !usedBy.includes(myId);
    });
    return coupons.sort((a, b) => ((b?.bypass_lock ? 1 : 0) - (a?.bypass_lock ? 1 : 0)));
}

function syncUpgradeStateToCache(upgradeObj) {
    const boot = AppCache.getBootstrap();
    if (!boot) return;
    boot.active_case_upgrade = upgradeObj || null;
    boot.my_active_cases = window.activeFreeCases || [];
    AppCache.setJSON('cache_bootstrap', boot, 'session_bootstrap');
}

function resetCasesCache() {
    AppCache.remove('shop_items_cache');
    AppCache.remove('session_shop_items');
    const boot = AppCache.getBootstrap();
    if (boot) {
        boot.my_active_cases = window.activeFreeCases || [];
        boot.active_case_upgrade = window.activeCaseUpgrade || null;
        boot._ts = 0;
        AppCache.setJSON('cache_bootstrap', boot, 'session_bootstrap');
    }
}

async function syncMyPromos() {
    try {
        const res = await makeApiRequest('/api/cs/my_active_promos', {}, 'GET', true);
        if (res?.active_cases) {
            window.activeFreeCases = res.active_cases;
            if (window.currentCategoryId && itemsCache[window.currentCategoryId] && typeof renderItems === 'function') {
                renderItems(itemsCache[window.currentCategoryId]);
            }
        }
    } catch (e) {
        console.error("Ошибка синхронизации промокодов:", e);
    }
}

// ================================================================
// 3. МГНОВЕННЫЙ ТЕХРЕЖИМ И СИНХРОНИЗАЦИЯ ВЕРСИИ СЕРВЕРА
// ================================================================
function showMaintenanceScreen(customText = 'Валька уже исправляет (или ломает)...') {
    AppCache.clearData();
    if (dom.loaderOverlay) dom.loaderOverlay.classList.add('hidden');
    const maintScreen = document.getElementById('maintenance-screen-hardcore');
    const maintText = document.getElementById('maintenance-hardcore-text');
    if (maintScreen) {
        maintScreen.style.display = 'flex';
        if (maintText) maintText.innerText = customText;
    } else {
        document.body.innerHTML = `<div style="position:fixed;inset:0;display:flex;background:#141414;align-items:center;justify-content:center;flex-direction:column;z-index:2147483647;"><i class="fa-solid fa-gear fa-spin" style="font-size:60px;color:#34c759;margin-bottom:20px;filter:drop-shadow(0 0 15px rgba(52,199,89,0.5));"></i><span style="font-weight:900;font-size:26px;color:#fff;text-transform:uppercase;letter-spacing:1px;">Тех. работы</span><span style="color:#34c759;font-size:14px;margin-top:10px;font-weight:bold;">${escapeHTML(customText)}</span></div>`;
    }
    document.body.style.overflow = 'hidden';
}

function hideMaintenanceScreen() {
    document.getElementById('anti-flash-style')?.remove();
    const maintScreen = document.getElementById('maintenance-screen-hardcore');
    if (maintScreen) maintScreen.style.display = 'none';
    document.body.style.overflow = '';
}

async function checkSystemStatusFast() {
    let status = null;
    if (window.__statusPromise) {
        status = await window.__statusPromise;
        window.__statusPromise = null;
    } else {
        const uid = Number(window.Telegram?.WebApp?.initDataUnsafe?.user?.id || userData?.telegram_id || 0) || 0;
        const ctrl = new AbortController();
        const tid = setTimeout(() => ctrl.abort(), 3500);
        try {
            const res = await fetch(`/api/v1/status?uid=${uid}&_t=${Date.now()}`, { method: 'GET', cache: 'no-store', signal: ctrl.signal });
            if (res.ok) status = await res.json();
        } catch {} finally { clearTimeout(tid); }
    }

    // Если на сервере вышла новая версия — запоминаем и 1 раз перезагружаем со свежими ?v=
    if (status?.app_version) {
        const prev = AppCache.getRaw('hl_static_ver');
        if (!prev) {
            AppCache.setRaw('hl_static_ver', status.app_version, 'both');
        } else if (prev !== status.app_version && AppCache.getRaw('hl_ver_reloaded', 'session') !== status.app_version) {
            AppCache.setRaw('hl_static_ver', status.app_version, 'both');
            AppCache.setRaw('hl_ver_reloaded', status.app_version, 'session');
            AppCache.clearData();
            window.location.reload();
            return { maintenance: false, reloading: true };
        }
    }
    return status;
}

// ================================================================
// 4. ЕДИНЫЙ API-КЛИЕНТ (NO-STORE + ЗАГОЛОВКИ + ПЕРЕХВАТ БЛОКИРОВОК)
// ================================================================
async function makeApiRequest(url, body = {}, method = 'POST', isSilent = false) {
    if (!isSilent && dom.loaderOverlay) dom.loaderOverlay.classList.remove('hidden');
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 25000);
    try {
        const authPayload = getAuthPayload();
        const options = {
            method,
            cache: 'no-store',
            headers: {
                'Content-Type': 'application/json',
                'X-Device-Id': AppCache.getRaw('frontend_device_id') || '',
                'X-Platform-Type': authPayload.platform_type || 'pc'
            },
            signal: controller.signal
        };

        let targetUrl = url;
        if (method !== 'GET') {
            options.body = JSON.stringify({ ...body, ...authPayload });
        } else {
            const sep = targetUrl.includes('?') ? '&' : '?';
            targetUrl += `${sep}initData=${encodeURIComponent(authPayload.initData)}&platform=${encodeURIComponent(authPayload.platform)}&platform_type=${encodeURIComponent(authPayload.platform_type)}`;
        }

        const response = await fetch(targetUrl, options);
        clearTimeout(timeoutId);

        if (response.status === 429) throw new Error('Cooldown active');
        if (response.status === 204) return null;

        const result = await response.json();

        if (!response.ok) {
            const detail = result.detail;
            if (detail && typeof detail === 'object') {
                if (detail.error_code === 'ACTIVITY_LOCK') {
                    window.showActivityWallModal(detail.current_msgs, detail.required_msgs);
                    throw new Error('Activity Lock');
                }
                if (detail.error_code === 'WEEKLY_TRUST_LIMIT') {
                    window.showTrustLimitModal();
                    throw new Error('Trust Lock');
                }
                if (detail.error_code === 'GLOBAL_DAILY_LIMIT' || detail.error_code === 'WEEKLY_MONEY_LIMIT') {
                    window.showBudgetLimitModal(detail.message);
                    throw new Error(detail.error_code === 'GLOBAL_DAILY_LIMIT' ? 'Global Lock' : 'Trust Lock');
                }
            }

            let rawError = result.detail || result.message || '';
            if (typeof rawError !== 'string') rawError = JSON.stringify(rawError);
            const errorDetail = rawError.toUpperCase();

            if (response.status === 403 && errorDetail.includes('BAN')) {
                document.getElementById('anti-flash-style')?.remove();
                document.body.innerHTML = `<div style="position:fixed;inset:0;background:#000;z-index:2147483647;display:flex;flex-direction:column;align-items:center;justify-content:center;color:#ff3b30;text-align:center;padding:30px;box-sizing:border-box;font-family:-apple-system,system-ui,sans-serif;"><i class="fa-solid fa-skull-crossbones" style="font-size:100px;margin-bottom:25px;filter:drop-shadow(0 0 20px rgba(255,59,48,0.6));animation:banPulse 2s infinite;"></i><h1 style="font-size:28px;font-weight:900;margin-bottom:10px;text-transform:uppercase;color:#fff;letter-spacing:1px;">Доступ ограничен</h1><p style="color:#fff;font-size:16px;line-height:1.5;margin-bottom:30px;opacity:0.9;max-width:300px;">Твой аккаунт заблокирован за нарушение правил системы.</p><a href="https://t.me/hatelove_twitch" target="_blank" style="display:inline-flex;align-items:center;gap:10px;background:#2AABEE;color:#fff;text-decoration:none;padding:14px 24px;border-radius:14px;font-weight:800;font-size:14px;box-shadow:0 4px 20px rgba(42,171,238,0.3);"><i class="fa-brands fa-telegram" style="font-size:18px;"></i> СВЯЗАТЬСЯ СО МНОЙ</a><p style="color:#555;font-size:11px;margin-top:25px;line-height:1.4;">Если ты считаешь, что это произошло по ошибке,<br>напиши в поддержку для разбора ситуации.</p></div><style>@keyframes banPulse{0%,100%{transform:scale(1);opacity:1}50%{transform:scale(1.05);opacity:0.8}}</style>`;
                document.body.style.overflow = 'hidden';
                document.body.style.position = 'fixed';
                window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('error');
                throw new Error('USER_BANNED');
            }

            if (result.detail && (errorDetail.includes('НЕ НАЙДЕН ПОЛЬЗОВАТЕЛЬ') || errorDetail.includes('BOT_USER_NOT_FOUND'))) {
                window.showBotAuthWarning();
                throw new Error('Bot Auth Required');
            }

            if (response.status === 400) {
                if (errorDetail.includes('DUPLICATE_TRADE_LINK')) {
                    window.showSecurityBlock("Эта Трейд-ссылка уже используется другим игроком! Мы удалили её. Укажите правильную ссылку ниже.");
                    throw new Error('Security Block');
                }
                if (errorDetail.includes('DUPLICATE_TWITCH')) {
                    window.customAlert("Этот Twitch-аккаунт уже привязан к другому пользователю! Обратитесь в поддержку.");
                    throw new Error('Security Block');
                }
            }

            if (response.status === 403) {
                window.customAlert(rawError || 'Доступ ограничен.');
                throw new Error('Security Block');
            }

            throw new Error(rawError || 'Ошибка сервера');
        }
        return result;
    } catch (e) {
        clearTimeout(timeoutId);
        console.error(`❌ [API] ${url}:`, e);
        if (e.name === 'AbortError') e.message = 'Превышено время ожидания ответа от сервера.';
        const silentErrors = ['Cooldown active', 'Security Block', 'USER_BANNED', 'Bot Auth Required', 'Activity Lock', 'Trust Lock', 'Global Lock'];
        if (!silentErrors.includes(e.message) && !isSilent) {
            customAlert(`Ошибка: ${e.message}`);
        }
        throw e;
    } finally {
        if (!isSilent && dom.loaderOverlay) dom.loaderOverlay.classList.add('hidden');
    }
}

// ================================================================
// 5. HEARTBEAT (ФОНОВАЯ СИНХРОНИЗАЦИЯ С ТРОТТЛИНГОМ И ТЕХРЕЖИМОМ)
// ================================================================
async function refreshDataSilently(force = false) {
    const now = Date.now();
    if (!force && (now - lastHeartbeatTs < 5000)) return;

    const env = detectEnvironmentSync();
    const hasWebToken = Boolean(AppCache.getRaw('tg_web_auth_token'));
    if (!env.isTelegramApp && !env.isVkApp && !hasWebToken) return;

    lastHeartbeatTs = now;
    try {
        const hbData = await makeApiRequest('/api/v1/user/heartbeat', {}, 'POST', true);
        if (!hbData) return;

        if (hbData.maintenance) {
            showMaintenanceScreen('Технические работы...');
            return;
        }

        // Если на сервере обновилась версия (деплой или кнопка в админке) — тихо перетягиваем свежий bootstrap
        if (hbData.app_version && AppCache.syncVersion(hbData.app_version)) {
            syncBootstrapInBackground(true);
        }

        if (hbData.is_active === false) return;

        if (hbData.tickets !== undefined) {
            userData.tickets = hbData.tickets;
            const tel = document.getElementById('ticketStats');
            if (tel) {
                const tNum = Number(hbData.tickets);
                tel.textContent = tNum % 1 === 0 ? tNum.toString() : tNum.toFixed(2).replace('.', ',');
            }
        }
        if (hbData.quest_id) {
            userData.active_quest_id = hbData.quest_id;
            userData.active_quest_progress = hbData.quest_progress;
        }
        if (hbData.has_active_challenge) {
            userData.challenge = userData.challenge || {};
            userData.challenge.progress_value = hbData.challenge_progress;
            userData.challenge.target_value = hbData.challenge_target;
        }

        updateShortcutStatuses(userData, allQuests);
        if (hbData.active_trade_status !== undefined) updateShopTile(hbData.active_trade_status);

        const giftContainer = document.getElementById('gift-container');
        const giftBtn = document.getElementById('daily-gift-btn');
        if (giftContainer && giftBtn && !(bonusGiftEnabled === true || String(bonusGiftEnabled).toLowerCase() === 'true')) {
            giftContainer.classList.add('hidden');
            giftBtn.style.display = 'none';
        }

        const gamesBtn = document.getElementById('nav-games-btn');
        if (gamesBtn && Array.isArray(hbData.game_status) && hbData.game_status.length > 0) {
            gamesBtn.classList.toggle('game-live', Boolean(hbData.game_status[0].is_active && userData.is_stream_online));
        }

        if (hbData.unread_notifications !== undefined) {
            updateNotificationBadgeUI(hbData.unread_notifications);
        }

        if (hbData.active_case_upgrade !== undefined) {
            if (JSON.stringify(window.activeCaseUpgrade || null) !== JSON.stringify(hbData.active_case_upgrade || null)) {
                window.activeCaseUpgrade = hbData.active_case_upgrade;
                syncUpgradeStateToCache(window.activeCaseUpgrade);
                renderActiveUpgradeBanner();
                if (document.getElementById('case-upgrade-manage-modal')) window.openCaseUpgradeModal();
            }
        }

        // Синхронизация активных розыгрышей в фоне
        makeApiRequest('/api/v1/raffles/active', {}, 'POST', true)
            .then(freshRaffles => { if (freshRaffles) initDynamicRaffleSlider(freshRaffles); })
            .catch(() => {});

        // Синхронизируем купоны с сохранением bypass_lock
        makeApiRequest('/api/cs/my_active_promos', {}, 'GET', true).then(res => {
            if (!res?.active_cases) return;
            const prevList = window.activeFreeCases || [];
            const pool = [...prevList];
            const merged = res.active_cases.map(inc => {
                if (typeof inc === 'string') {
                    const idx = pool.findIndex(p => p && typeof p === 'object' && (p.target_case_name || '').trim().toLowerCase() === inc.trim().toLowerCase());
                    return idx > -1 ? pool.splice(idx, 1)[0] : inc;
                }
                if (inc && typeof inc === 'object' && inc.bypass_lock === undefined) {
                    const idx = pool.findIndex(p => p && typeof p === 'object' && (
                        (inc.code && p.code === inc.code) ||
                        ((p.target_case_name || '').trim().toLowerCase() === (inc.target_case_name || '').trim().toLowerCase())
                    ));
                    if (idx > -1) return { ...inc, bypass_lock: pool.splice(idx, 1)[0].bypass_lock };
                }
                return inc;
            });
            if (JSON.stringify(prevList) !== JSON.stringify(merged)) {
                window.activeFreeCases = merged;
                if (window.currentCategoryId && itemsCache[window.currentCategoryId]) renderItems(itemsCache[window.currentCategoryId]);
            }
        }).catch(() => {});
    } catch (e) {
        console.error("Ошибка обновления данных в фоне:", e);
    }
}

// ================================================================
// 6. ГЛАВНЫЙ РЕНДЕР, АВТООТКРЫТИЕ МАГАЗИНА И ЗАПУСК MAIN()
// ================================================================
function applyBalanceSnapshot(user) {
    if (!user) return;
    if (typeof window.renderBalanceUI === 'function') {
        window.renderBalanceUI(user.balance, user.tickets);
    } else {
        const balEl = document.getElementById('user-balance');
        if (balEl && user.balance !== undefined) balEl.textContent = Number(user.balance).toLocaleString('ru-RU');
        const tEl = document.getElementById('ticketStats');
        if (tEl && user.tickets !== undefined) tEl.textContent = Number(user.tickets).toLocaleString('ru-RU');
    }
    document.getElementById('refresh-icon')?.classList.remove('fa-spin');
}

async function renderFullInterface(data) {
    userData = data.user || {};
    allQuests = data.quests || [];
    const menuContent = data.menu;

    window.activeFreeCases = data.my_active_cases || [];

    if (Array.isArray(data.case_upgrade_rules)) {
        window.caseUpgradeRulesMap = {};
        data.case_upgrade_rules.forEach(r => {
            if (r?.enabled && r.case_tag && r.target_case_tag) {
                window.caseUpgradeRulesMap[r.case_tag.trim().toLowerCase()] = r;
            }
        });
    }
    if (data.active_case_upgrade !== undefined) {
        window.activeCaseUpgrade = data.active_case_upgrade;
        if (typeof renderActiveUpgradeBanner === 'function') renderActiveUpgradeBanner();
    }

    const ticketEl = document.getElementById('ticketStats');
    if (ticketEl) {
        const tNum = Number(userData.tickets || 0);
        ticketEl.textContent = tNum % 1 === 0 ? tNum.toString() : tNum.toFixed(2).replace('.', ',');
    }

    const nameEl = document.getElementById('fullName');
    if (nameEl) nameEl.textContent = userData.full_name || 'Профиль';

    const adminEl = document.getElementById('nav-admin');
    if (userData.is_admin && adminEl) adminEl.classList.remove('hidden');

    const avatarEl = document.getElementById('user-avatar');
    if (avatarEl) {
        const setPlaceholder = (el) => {
            const letter = (userData.full_name || 'U').charAt(0).toUpperCase();
            el.src = `https://placehold.co/64x64/2c2c2e/FFD700?text=${letter}`;
            el.onerror = null;
        };
        avatarEl.onerror = function() { setPlaceholder(this); };
        const imgTimeout = setTimeout(() => {
            if (!avatarEl.complete || avatarEl.naturalWidth === 0) setPlaceholder(avatarEl);
        }, 4000);
        avatarEl.onload = () => clearTimeout(imgTimeout);
        if (userData.photo_url) avatarEl.src = userData.photo_url;
        else setPlaceholder(avatarEl);
    }

    checkReferralAndWelcome(userData);

    if (menuContent) {
        if (menuContent.bonus_gift_enabled !== undefined) bonusGiftEnabled = menuContent.bonus_gift_enabled;
        if (menuContent.coins_purchases_enabled !== undefined) window.coinsPurchasesEnabled = menuContent.coins_purchases_enabled;

        const setupSlide = (id, enabled, url, link) => {
            const slide = document.querySelector(`[data-event="${id}"]`);
            if (!slide) return;
            const show = enabled || userData.is_admin;
            slide.style.display = show ? '' : 'none';
            if (show) {
                if (link) slide.href = link;
                const img = slide.querySelector('img');
                if (url && img) img.src = url;
            }
        };
        setupSlide('skin_race', menuContent.skin_race_enabled, menuContent.menu_banner_url);
        setupSlide('auction', menuContent.auction_enabled, menuContent.auction_banner_url || menuContent.auction_slide_data?.image_url || null, '/auction');

        const cpSlide = document.querySelector('[data-event="checkpoint"]');
        if (cpSlide) {
            const cpNameEl = document.getElementById('cp-banner-name');
            if (cpNameEl) cpNameEl.textContent = userData.twitch_login || (userData.full_name ? userData.full_name.split(' ')[0] : 'Игрок');
            const cpLevelEl = document.getElementById('cp-banner-level');
            if (cpLevelEl) cpLevelEl.textContent = userData.checkpoint_level || 0;

            const cpAlertEl = document.getElementById('cp-banner-alert');
            if (cpAlertEl) {
                const unclaimed = Array.isArray(userData.bp_quests)
                    ? userData.bp_quests.filter(q => q.is_completed === true && q.is_claimed === false).length
                    : 0;
                if (unclaimed > 0) {
                    cpAlertEl.style.display = 'inline-block';
                    cpAlertEl.innerHTML = `<i class="fa-solid fa-gift fa-bounce" style="margin-right:5px;color:#ff3b30;"></i>ЗАБЕРИ НАГРАДУ ЗА ЗАДАНИЕ`;
                    Object.assign(cpAlertEl.style, {
                        background: '#FFD700', color: '#000', fontWeight: '900',
                        boxShadow: '0 0 15px rgba(255,215,0,0.6)', border: 'none', animation: 'statusPulse 2s infinite'
                    });
                } else {
                    cpAlertEl.style.display = 'none';
                }
            }
            const cpBannerImg = document.getElementById('checkpoint-banner-img');
            if (cpBannerImg && menuContent.checkpoint_banner_url) cpBannerImg.src = menuContent.checkpoint_banner_url;
            cpSlide.style.display = (userData.is_checkpoint_globally_enabled || menuContent.checkpoint_enabled || userData.is_admin) ? '' : 'none';
        }
    }

    const eventSlide = document.querySelector('[data-event="cauldron"]');
    if (eventSlide && data.cauldron) {
        const show = data.cauldron.is_visible_to_users || userData.is_admin;
        eventSlide.style.display = show ? '' : 'none';
        if (show && data.cauldron.banner_image_url) {
            const img = eventSlide.querySelector('img');
            if (img) img.src = data.cauldron.banner_image_url;
        }
    }

    renderPromoBanners(data.promo_banners || []);
    updateShortcutStatuses(userData, allQuests);
    updateShopTile(userData.active_trade_status || 'none');

    if (data.matrix_quest !== undefined || data.welcome_config) {
        checkMatrixEvent(data.matrix_quest, data.welcome_config);
    }

    const scoreVal = userData.trust_score !== undefined ? parseFloat(userData.trust_score) : 30.0;
    const miniStatusText = document.getElementById('mini-trust-status-text');
    const miniScoreVal = document.getElementById('mini-trust-score-val');
    const miniWarning = document.getElementById('mini-trust-warning');
    const miniMultVal = document.getElementById('mini-trust-mult-val');

    if (miniStatusText && miniScoreVal) {
        miniScoreVal.textContent = scoreVal.toFixed(1);
        if (scoreVal < 30) {
            miniStatusText.textContent = 'Пониженный';
            miniStatusText.style.color = '#ff3b30';
            if (miniWarning && miniMultVal) { miniWarning.style.display = 'block'; miniMultVal.textContent = '3x'; }
        } else if (scoreVal >= 70) {
            miniStatusText.textContent = 'Повышенный';
            miniStatusText.style.color = '#34c759';
            if (miniWarning) miniWarning.style.display = 'none';
        } else {
            miniStatusText.textContent = 'Базовый';
            miniStatusText.style.color = '#8e8e93';
            if (miniWarning && miniMultVal) { miniWarning.style.display = 'block'; miniMultVal.textContent = '2x'; }
        }
    }

    const premiumBtn = document.getElementById('premium-status-btn');
    if (premiumBtn) {
        if (userData.is_admin) {
            premiumBtn.classList.remove('hidden');
            const isPremium = false;
            const icon = document.getElementById('premium-status-icon');
            const text = document.getElementById('premium-status-text');
            if (icon && text) {
                icon.style.color = isPremium ? '#ffd700' : '#8e8e93';
                icon.style.filter = isPremium ? 'drop-shadow(0 0 5px rgba(255,215,0,0.5))' : 'none';
                text.style.color = isPremium ? '#ffd700' : '#fff';
                text.textContent = isPremium ? 'КРУТОЙ' : 'ОБЫЧНЫЙ';
            }
        } else {
            premiumBtn.classList.add('hidden');
        }
    }
}

function checkAutoOpenShop() {
    const tgParam = window.Telegram?.WebApp?.initDataUnsafe?.start_param;
    const urlParam = new URLSearchParams(window.location.search).get('startapp');
    const needsShop = AppCache.getRaw('force_open_shop') === 'true' || tgParam === 'cases' || urlParam === 'cases';
    if (!needsShop) return;
    AppCache.remove('force_open_shop');

    let attempts = 0;
    const shopInterval = setInterval(() => {
        const shopTab = document.querySelector('.toggle-option[data-target="view-shop"]');
        if (shopTab) {
            clearInterval(shopInterval);
            document.querySelectorAll('.toggle-option').forEach(o => o.classList.remove('active'));
            shopTab.classList.add('active');
            document.querySelectorAll('.view-section').forEach(s => s.classList.remove('active'));
            document.getElementById('view-shop')?.classList.add('active');
            const slider = document.querySelector('.toggle-slider');
            if (slider) slider.style.transform = 'translateX(100%)';
            if (typeof loadCategory === 'function') loadCategory(2716312);
        }
        if (++attempts > 50) clearInterval(shopInterval);
    }, 100);
}

function setupBrowserLayoutIfNeeded() {
    document.body.classList.add('browser-mode');
    if (getPlatformType() === 'pc') {
        const dashboard = document.getElementById('view-dashboard');
        const shop = document.getElementById('view-shop');
        if (dashboard && shop) {
            const sep = document.createElement('div');
            sep.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;gap:15px;margin:40px 16px 20px 16px;"><div style="flex-grow:1;height:1px;background:linear-gradient(to right,transparent,rgba(255,215,0,0.3));"></div><h2 style="color:#ffd700;font-size:20px;font-weight:900;text-transform:uppercase;letter-spacing:1px;margin:0;text-shadow:0 0 10px rgba(255,215,0,0.4);"><i class="fa-solid fa-box-open" style="margin-right:5px;"></i> Магазин</h2><div style="flex-grow:1;height:1px;background:linear-gradient(to left,transparent,rgba(255,215,0,0.3));"></div></div>`;
            dashboard.appendChild(sep);
            while (shop.childNodes.length > 0) dashboard.appendChild(shop.childNodes[0]);
            shop.remove();
        }

        const toggleWrapper = document.getElementById('mode-toggle');
        if (toggleWrapper) {
            toggleWrapper.querySelector('.toggle-option[data-target="view-shop"]')?.remove();
            const style = document.createElement('style');
            style.textContent = `body.browser-mode #mode-toggle.toggle-wrapper{width:200px!important;}body.browser-mode #mode-toggle .toggle-slider{width:calc(50% - 2.5px)!important;}`;
            document.head.appendChild(style);

            const cloned = toggleWrapper.cloneNode(true);
            toggleWrapper.parentNode.replaceChild(cloned, toggleWrapper);
            const opts = cloned.querySelectorAll('.toggle-option');
            const slider = cloned.querySelector('.toggle-slider');
            const views = document.querySelectorAll('.view-section');
            opts.forEach((opt, idx) => {
                opt.addEventListener('click', () => {
                    slider.style.transform = `translateX(${idx * 100}%)`;
                    opts.forEach(o => o.classList.remove('active'));
                    opt.classList.add('active');
                    const tid = opt.getAttribute('data-target');
                    views.forEach(sec => sec.classList.toggle('active', sec.id === tid));
                    requestAnimationFrame(updateShopScrollHint); // <-- ДОБАВИТЬ
                });
            });
        }

        const banner = document.getElementById('main-slider-container');
        const actionCards = document.querySelector('.action-cards-grid');
        if (banner && actionCards && !banner.parentNode.classList.contains('browser-hero-grid')) {
            const heroGrid = document.createElement('div');
            heroGrid.className = 'browser-hero-grid';
            banner.parentNode.insertBefore(heroGrid, banner);
            heroGrid.appendChild(banner);
            heroGrid.appendChild(actionCards);
        }
    }

    if (!AppCache.getRaw('tg_web_auth_token') && !AppCache.getRaw('web_guest_dismissed', 'session')) {
        setTimeout(() => window.showWebAuthModal?.(), 400);
    }
}

async function applyBootstrapData(bootstrapData, shopData) {
    if (!bootstrapData) return;
    if (bootstrapData.maintenance) {
        showMaintenanceScreen();
        return;
    }
    if (bootstrapData.app_version) AppCache.syncVersion(bootstrapData.app_version);

    hideMaintenanceScreen();
    AppCache.setBootstrap(bootstrapData);
    if (shopData) AppCache.setShopCategory(2716312, shopData);

    await renderFullInterface(bootstrapData);
    applyBalanceSnapshot(bootstrapData.user);
    if (bootstrapData.unread_notifications !== undefined) updateNotificationBadgeUI(bootstrapData.unread_notifications);
    await initDynamicRaffleSlider(bootstrapData.raffles || []);
    initDynamicAuction(bootstrapData.auctions || bootstrapData.active_auctions || []);
    if (bootstrapData.p2p_trades) checkActiveTradesBackground(bootstrapData.p2p_trades);
    if (typeof syncPremiumGiftButton === 'function') syncPremiumGiftButton(bootstrapData.gift_available);
    if (shopData) loadCategory(2716312, shopData);
    setupSlider();
}

async function syncBootstrapInBackground(fullRender = false) {
    try {
        const [freshBoot, freshShop] = await Promise.all([
            makeApiRequest('/api/v1/bootstrap', {}, 'POST', true).catch(() => null),
            makeApiRequest('/api/v1/shop/goods?category_id=2716312', {}, 'GET', true).catch(() => null)
        ]);
        if (freshBoot?.maintenance) {
            showMaintenanceScreen();
            return;
        }
        if (freshBoot) {
            if (freshBoot.app_version) AppCache.syncVersion(freshBoot.app_version);
            if (fullRender) {
                await applyBootstrapData(freshBoot, freshShop);
                return;
            }
            AppCache.setBootstrap(freshBoot);
            if (freshBoot.user) {
            userData = freshBoot.user;
            applyBalanceSnapshot(freshBoot.user);
            }
            if (freshBoot.unread_notifications !== undefined) updateNotificationBadgeUI(freshBoot.unread_notifications);
            if (freshBoot.raffles) initDynamicRaffleSlider(freshBoot.raffles);
            if (freshBoot.auctions) initDynamicAuction(freshBoot.auctions);
            if (freshBoot.welcome_config) checkMatrixEvent(freshBoot.matrix_quest, freshBoot.welcome_config);
            if (Array.isArray(freshBoot.promo_banners)) { renderPromoBanners(freshBoot.promo_banners); setupSlider(); }
            if (typeof syncPremiumGiftButton === 'function') syncPremiumGiftButton(freshBoot.gift_available);

            let needShopRerender = false;
            if (Array.isArray(freshBoot.case_upgrade_rules)) {
                window.caseUpgradeRulesMap = {};
                freshBoot.case_upgrade_rules.forEach(r => {
                    if (r?.enabled && r.case_tag && r.target_case_tag) window.caseUpgradeRulesMap[r.case_tag.trim().toLowerCase()] = r;
                });
            }
            if (freshBoot.active_case_upgrade !== undefined && JSON.stringify(window.activeCaseUpgrade || null) !== JSON.stringify(freshBoot.active_case_upgrade || null)) {
                window.activeCaseUpgrade = freshBoot.active_case_upgrade;
                needShopRerender = true;
            }
            if (freshBoot.my_active_cases && JSON.stringify(window.activeFreeCases || []) !== JSON.stringify(freshBoot.my_active_cases)) {
                window.activeFreeCases = freshBoot.my_active_cases;
                needShopRerender = true;
            }
            if (needShopRerender && window.currentCategoryId && itemsCache[window.currentCategoryId]) {
                renderItems(itemsCache[window.currentCategoryId]);
            }
        }
        if (freshShop) {
            AppCache.setShopCategory(2716312, freshShop);
            loadCategory(2716312, freshShop);
        }
    } catch {}
}

async function main() {
    console.log("🚀 [MAIN] Старт инициализации");
    if (window.isVk && !window.vkParams) {
        await BootProfiler.track('VK Bridge config', fetchVkParamsFromBridge);
    }

    let env = detectEnvironmentSync();
    const statusPromise = BootProfiler.track(
        'GET /api/v1/status',
        checkSystemStatusFast,
        (s) => s ? `ver=${s.app_version || '-'}, maint=${Boolean(s.maintenance)}` : 'timeout/null'
    );

    if (!env.isVkApp && typeof window.Telegram === 'undefined' && env.isTelegramApp) {
        await BootProfiler.track('Резервная подгрузка Telegram SDK', () => new Promise(resolve => {
            const s = document.createElement('script');
            s.src = 'https://telegram.org/js/telegram-web-app.js';
            s.onload = s.onerror = resolve;
            document.head.appendChild(s);
            setTimeout(resolve, 2500);
        }));
    }

    if (!env.isVkApp && window.Telegram?.WebApp && !window.Telegram.WebApp.initData && !env.savedInitData) {
        const sdkStart = performance.now();
        try { window.Telegram.WebApp.ready(); } catch {}
        const maxAttempts = (window.Telegram.WebApp.platform && window.Telegram.WebApp.platform !== 'unknown') ? 25 : 4;
        let tries = 0;
        for (let i = 0; i < maxAttempts && !window.Telegram.WebApp.initData; i++) {
            tries++;
            await new Promise(r => setTimeout(r, 100));
        }
        BootProfiler.record('Ожидание TG initData', sdkStart, performance.now(), `попыток: ${tries}/${maxAttempts}`);
    }

    env = detectEnvironmentSync();
    let isBrowserMode = env.isWebBrowser;

    if (isBrowserMode) {
        document.body.classList.remove('ios-mode', 'android-mode', 'desktop-mode', 'tg-mode');
        document.body.classList.add('browser-mode');
    } else if (env.isTelegramApp) {
        document.body.classList.remove('browser-mode');
        document.body.classList.add('tg-mode');
    }

    if (env.isVkApp && !window.vkParams) {
        dom.loaderOverlay?.classList.add('hidden');
        BootProfiler.report('vk-no-params');
        return;
    }

    if (isBrowserMode) setupBrowserLayoutIfNeeded();

    try {
        // 1. Быстрый шлюз техрежима и автосброс кэша по версии с сервера
        const fastStatus = await statusPromise;
        if (fastStatus?.reloading) return;
        const hasWebToken = Boolean(isBrowserMode && AppCache.getRaw('tg_web_auth_token'));
        if (fastStatus?.maintenance && !hasWebToken) {
            showMaintenanceScreen();
            BootProfiler.report('maintenance');
            return;
        }
        if (fastStatus?.app_version) {
            AppCache.syncVersion(fastStatus.app_version);
        }

        const activeTgInit = window.Telegram?.WebApp?.initData || env.savedInitData || AppCache.getRaw('hatelavka_tg_init_data', 'session') || '';
        if (!env.isVkApp && !env.isTelegramApp && !isBrowserMode && !activeTgInit) {
            isBrowserMode = true;
            document.body.classList.remove('tg-mode');
            document.body.classList.add('browser-mode');
        }

        // 2. Тёплый кэш — мгновенный вход без лоадера
        const cachedBootstrap = AppCache.getBootstrap();
        const cachedShop = AppCache.getShopAll()[2716312];
        let isCached = false;

        if (cachedBootstrap && !cachedBootstrap.maintenance && cachedShop) {
            const cacheRenderStart = performance.now();
            hideMaintenanceScreen();
            if (dom.loaderOverlay) {
                dom.loaderOverlay.style.opacity = '0';
                dom.loaderOverlay.classList.add('hidden');
            }
            await renderFullInterface(cachedBootstrap);
            applyBalanceSnapshot(cachedBootstrap.user);
            if (cachedBootstrap.unread_notifications !== undefined) updateNotificationBadgeUI(cachedBootstrap.unread_notifications);
            initDynamicRaffleSlider(cachedBootstrap.raffles || []);
            loadCategory(2716312, cachedShop);
            initDynamicAuction(cachedBootstrap.auctions || cachedBootstrap.active_auctions || []);
            if (cachedBootstrap.p2p_trades) checkActiveTradesBackground(cachedBootstrap.p2p_trades);
            setupSlider();
            isCached = true;

            const cacheAge = Date.now() - (cachedBootstrap._ts || 0);
            BootProfiler.record('Рендер из кэша', cacheRenderStart, performance.now(), `возраст кэша: ${Math.round(cacheAge / 1000)}с`);

            if (cachedBootstrap._ts > 0 && cacheAge < CACHE_TTL_MS) {
                BootProfiler.report('warm-cache');
                loadGlobalStats();
                checkAutoOpenShop();
                syncBootstrapInBackground(false);
                return;
            }
        } else {
            // Холодный старт: держим шторку поверх всего до полной готовности
            if (dom.loaderOverlay) {
                dom.loaderOverlay.classList.remove('hidden');
                dom.loaderOverlay.style.opacity = '1';
            }
            updateLoading(10, 'Загрузка профиля...');
        }

        // 3. Полная загрузка данных с сервера (без тяжёлой статистики — она идёт в фоне)
        const [bootstrapData, shopData] = await Promise.all([
            BootProfiler.track('POST /api/v1/bootstrap', () => makeApiRequest('/api/v1/bootstrap', {}, 'POST', true)),
            BootProfiler.track(
                'GET /api/v1/shop/goods',
                () => makeApiRequest('/api/v1/shop/goods?category_id=2716312', {}, 'GET', true).catch(() => null),
                (items) => Array.isArray(items) ? `товаров: ${items.length}` : 'null'
            )
        ]);

        if (bootstrapData?.maintenance) {
            showMaintenanceScreen();
            BootProfiler.report('maintenance');
            return;
        }

        // 4. На холодном старте полностью предзагружаем и декодируем все картинки + шрифты иконок
        if (!isCached) {
            updateLoading(35, 'Загрузка ресурсов...');
            const allImages = collectAllBootImages(bootstrapData, shopData);

            const fontsReady = document.fonts?.ready
                ? BootProfiler.track('Шрифты (FontAwesome / UI)', () => Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 1500))]))
                : Promise.resolve();

            const imagesReady = BootProfiler.track(
                'Предзагрузка всех картинок',
                () => preloadImages(allImages, {
                    timeoutMs: 8000,
                    onItemDone: BootProfiler.addImageStat,
                    onProgress: (done, total) => {
                        const pct = 35 + Math.round((done / Math.max(1, total)) * 57);
                        updateLoading(pct, `Загрузка (${done}/${total}) ·`);
                    }
                }),
                (res) => `готово ${res?.done ?? 0}/${res?.total ?? allImages.length}` + (res?.timedOut?.length ? `, таймаут: ${res.timedOut.length}` : '')
            );

            await Promise.all([fontsReady, imagesReady]);
            updateLoading(95, 'Подготовка меню...');
        }

        // 5. Рендерим весь интерфейс целиком за закрытой шторкой
        await BootProfiler.track('applyBootstrapData (рендер DOM)', () => applyBootstrapData(bootstrapData, shopData));

        loadGlobalStats();
        checkAutoOpenShop();

        // 6. Ждём 2 кадра, чтобы браузер гарантированно отрисовал DOM, и плавно поднимаем шторку
        if (!isCached) {
            updateLoading(100, 'Готово!');
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
            if (dom.loaderOverlay) {
                dom.loaderOverlay.style.opacity = '0';
                setTimeout(() => dom.loaderOverlay.classList.add('hidden'), 350);
            }
        }

        BootProfiler.report(isCached ? 'stale-cache-refresh' : 'cold-start');
    } catch (e) {
        console.error("❌ [MAIN] КРИТИЧЕСКАЯ ОШИБКА:", e);
        BootProfiler.report('error');
        if (dom.loaderOverlay) {
            dom.loaderOverlay.style.opacity = '0';
            setTimeout(() => dom.loaderOverlay.classList.add('hidden'), 300);
        }
        if (['Security Block', 'USER_BANNED', 'Bot Auth Required'].includes(e.message)) return;

        if (!document.querySelector('.shop-item')) {
            if (dom.loadingText) dom.loadingText.textContent = 'Критическая ошибка';
            document.body.innerHTML = `<div style="display:flex;height:100vh;width:100vw;background:#121212;align-items:center;justify-content:center;flex-direction:column;color:#ff3b30;font-family:sans-serif;text-align:center;padding:20px;"><i class="fa-solid fa-triangle-exclamation" style="font-size:40px;margin-bottom:15px;"></i><b style="font-size:18px;">Ошибка соединения</b><p style="color:#888;margin-top:10px;">Проверьте интернет и попробуйте снова</p><button onclick="window.location.reload()" style="margin-top:25px;padding:12px 24px;background:#FFD700;color:#000;border:none;border-radius:12px;font-weight:900;text-transform:uppercase;">Перезагрузить</button></div>`;
        }
    }
}

async function loadGlobalStats() {
    try {
        const stats = await makeApiRequest('/api/v1/stats/general', {}, 'GET', true);
        if (stats) {
            animateCounter('stat-cases-opened', stats.total_cases || 0);
            animateCounter('stat-skins-issued', stats.total_withdrawn || 0);
        }
    } catch {}
}

function animateCounter(elementId, endValue) {
    const el = document.getElementById(elementId);
    if (!el) return;
    const startValue = parseInt(el.textContent.replace(/\s/g, ''), 10) || 0;
    if (startValue === endValue) return;
    const duration = 1500;
    let startTs = null;
    const step = (ts) => {
        if (!startTs) startTs = ts;
        const progress = Math.min((ts - startTs) / duration, 1);
        const eased = 1 - Math.pow(1 - progress, 4);
        el.textContent = Math.floor(eased * (endValue - startValue) + startValue).toLocaleString('ru-RU');
        if (progress < 1) requestAnimationFrame(step);
        else el.textContent = endValue.toLocaleString('ru-RU');
    };
    requestAnimationFrame(step);
}
// ================================================================
// ЧАСТЬ 2: УВЕДОМЛЕНИЯ, UI/СВАЙПЫ, СЛАЙДЕРЫ, АВТОРИЗАЦИЯ, ПОДАРКИ, MATRIX
// ================================================================

// ================================================================
// 7. ИСТОРИЯ УВЕДОМЛЕНИЙ
// ================================================================
function updateNotificationBadgeUI(count) {
    const badge = document.getElementById('logo-notification-badge');
    const bellIcon = document.querySelector('.bell-wrapper i.fa-bell');
    if (!badge) return;

    if (count > 0) {
        badge.textContent = count > 99 ? '99+' : count;
        badge.classList.remove('hidden');
        if (bellIcon) {
            bellIcon.style.color = '#ffd700';
            bellIcon.style.textShadow = '0 0 8px rgba(255,215,0,0.4)';
        }
    } else {
        badge.classList.add('hidden');
        if (bellIcon) {
            bellIcon.style.color = '';
            bellIcon.style.textShadow = 'none';
        }
    }
}
// Алиас для обратной совместимости
const updateNotificationsBadge = updateNotificationBadgeUI;

window.deleteNotification = async function(event, notifId) {
    event.stopPropagation();
    const card = event.target.closest('.notif-item');
    if (!card) return;

    card.style.opacity = '0';
    card.style.transform = 'scale(0.95)';
    setTimeout(() => { card.style.display = 'none'; }, 300);

    try {
        await makeApiRequest('/api/v1/notifications/delete', { id: notifId }, 'POST', true);
    } catch {
        card.style.display = 'flex';
        setTimeout(() => { card.style.opacity = '1'; card.style.transform = 'scale(1)'; }, 50);
    }
};

window.openNotificationsHistory = async function() {
    updateNotificationBadgeUI(0);
    showShopModal({
        title: "🔔 Уведомления",
        subtitle: '<div style="text-align:center;padding:30px;"><i class="fa-solid fa-spinner fa-spin" style="font-size:24px;color:#ffd700;"></i><br><br>Загрузка истории...</div>',
        confirmText: "Закрыть",
        confirmClass: "btn-cancel-modal",
        showCancel: false,
        onConfirm: (close) => close()
    });

    const iconsMap = {
        coins: ['<i class="fa-solid fa-coins" style="color:#ffd700;"></i>', 'rgba(255,215,0,0.1)'],
        tickets: ['<i class="fa-solid fa-ticket" style="color:#9146ff;"></i>', 'rgba(145,70,255,0.1)'],
        error: ['<i class="fa-solid fa-circle-xmark" style="color:#ff3b30;"></i>', 'rgba(255,59,48,0.1)'],
        system: ['<i class="fa-solid fa-check" style="color:#34c759;"></i>', 'rgba(52,199,89,0.1)'],
        success: ['<i class="fa-solid fa-check" style="color:#34c759;"></i>', 'rgba(52,199,89,0.1)']
    };

    try {
        const res = await makeApiRequest('/api/v1/notifications', {}, 'GET', true);
        const notifs = res?.notifications || [];
        let html = '<div style="max-height:65vh;overflow-y:auto;padding-right:6px;text-align:left;overflow-x:hidden;width:100%;box-sizing:border-box;">';

        if (!notifs.length) {
            html += '<div style="text-align:center;color:#888;padding:40px 10px;"><i class="fa-regular fa-bell-slash" style="font-size:32px;margin-bottom:12px;opacity:0.4;"></i><br><span style="font-size:12px;">Здесь пока пусто.</span><br><span style="font-size:10px;opacity:0.6;">Вся история начислений будет храниться тут.</span></div>';
        } else {
            notifs.forEach(n => {
                const [icon, iconBg] = iconsMap[n.type] || ['<i class="fa-solid fa-bell" style="color:#8e8e93;"></i>', 'rgba(255,255,255,0.05)'];
                const d = new Date(n.created_at);
                const dateStr = `${d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })} в ${d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
                const border = n.is_read ? 'rgba(255,255,255,0.03)' : 'rgba(255,215,0,0.3)';
                html += `<div class="notif-item" style="background:#232325;border-radius:12px;padding:10px 32px 20px 10px;margin-bottom:2px;position:relative;border:1px solid ${border};transition:opacity 0.3s,transform 0.3s;box-sizing:border-box;width:100%;display:flex;align-items:flex-start;gap:10px;">
                    <div style="width:32px;height:32px;border-radius:50%;background:${iconBg};display:flex;align-items:center;justify-content:center;flex-shrink:0;font-size:14px;">${icon}</div>
                    <div style="flex-grow:1;display:flex;flex-direction:column;min-width:0;padding-bottom:2px;">
                        <div style="font-size:13px;font-weight:700;color:#fff;margin-bottom:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHTML(n.title)}</div>
                        <div style="font-size:11px;color:#aaa;line-height:1.3;word-break:break-word;overflow-wrap:anywhere;">${escapeHTML(n.message)}</div>
                    </div>
                    <div style="position:absolute;bottom:-4px;right:10px;font-size:9px;font-weight:500;color:#666;">${dateStr}</div>
                    <div style="position:absolute;top:10px;right:10px;width:24px;height:24px;cursor:pointer;opacity:0.5;display:flex;justify-content:flex-end;" onclick="deleteNotification(event,'${n.id}')"><i class="fa-solid fa-trash" style="color:#ff3b30;font-size:12px;"></i></div>
                </div>`;
            });
        }
        html += '</div>';

        const subtitleEl = document.querySelector('.custom-confirm-box .confirm-subtitle');
        if (subtitleEl) subtitleEl.innerHTML = html;

        if (notifs.some(n => !n.is_read)) {
            await makeApiRequest('/api/v1/notifications/read', { user_id: window.Telegram?.WebApp?.initDataUnsafe?.user?.id }, 'POST', true);
        }
    } catch {
        const subtitleEl = document.querySelector('.custom-confirm-box .confirm-subtitle');
        if (subtitleEl) subtitleEl.innerHTML = '<div style="color:#ff3b30;text-align:center;padding:20px;font-size:12px;">Не удалось загрузить историю.</div>';
    }
};

// ================================================================
// 8. ИНТЕРФЕЙС, ПЛИТКИ И СВАЙПЫ
// ================================================================
function setupNewUI() {
    const menuBtn = document.getElementById('open-menu-btn');
    const closeMenuBtn = document.getElementById('close-menu-btn');
    const sideMenu = document.getElementById('side-menu-overlay');

    const toggleMenu = (show) => {
        sideMenu?.classList.toggle('active', show);
        document.body.style.overflow = show ? 'hidden' : '';
    };
    menuBtn?.addEventListener('click', () => toggleMenu(true));
    closeMenuBtn?.addEventListener('click', () => toggleMenu(false));
    sideMenu?.addEventListener('click', (e) => { if (e.target === sideMenu) toggleMenu(false); });

    const toggleOptions = document.querySelectorAll('.toggle-option');
    const toggleSlider = document.querySelector('.toggle-slider');
    const viewSections = document.querySelectorAll('.view-section');

    toggleOptions.forEach((option, index) => {
        option.addEventListener('click', () => {
            if (toggleSlider) toggleSlider.style.transform = `translateX(${index * 100}%)`;
            toggleOptions.forEach(opt => opt.classList.remove('active'));
            option.classList.add('active');

            const targetId = option.getAttribute('data-target');
            viewSections.forEach(sec => sec.classList.toggle('active', sec.id === targetId));
            window.Telegram?.WebApp?.HapticFeedback?.selectionChanged?.();

            if (targetId === 'view-shop' && !isShopLoaded) {
                loadCategory(2716312);
                isShopLoaded = true;
            }
            requestAnimationFrame(updateShopScrollHint);
        });
    });
}

function updateShortcutStatuses(uData, quests) {
    const chalStatus = document.getElementById('metro-challenge-status');
    const chalFill = document.getElementById('metro-challenge-fill');
    if (chalStatus && chalFill) {
        if (!uData.is_stream_online) {
            chalStatus.textContent = 'ОФФЛАЙН'; chalStatus.style.color = '#ff453a'; chalFill.style.width = '0%';
        } else if (uData.challenge) {
            const ch = uData.challenge;
            const prog = ch.progress_value || 0, target = ch.target_value || 1;
            if (ch.claimed_at) { chalStatus.textContent = 'ПОЛУЧЕНО'; chalStatus.classList.add('metro-status-done'); chalFill.style.width = '100%'; }
            else if (prog >= target) { chalStatus.textContent = 'ЗАБРАТЬ!'; chalStatus.classList.add('metro-status-done'); chalFill.style.width = '100%'; }
            else { chalStatus.textContent = `${prog} / ${target}`; chalStatus.classList.remove('metro-status-done'); chalStatus.style.color = ''; chalFill.style.width = `${(prog / target) * 100}%`; }
        } else {
            chalStatus.textContent = 'Нет активного'; chalFill.style.width = '0%';
        }
    }

    const questStatus = document.getElementById('metro-quest-status');
    const questFill = document.getElementById('metro-quest-fill');
    if (questStatus && questFill) {
        if (!uData.active_quest_id) {
            questStatus.innerHTML = uData.is_stream_online ? '<i class="fa-brands fa-twitch"></i> Выбрать' : '<i class="fa-brands fa-telegram"></i> Выбрать';
            questFill.style.width = '0%'; questStatus.classList.remove('metro-status-done'); questStatus.style.color = '';
        } else {
            const quest = (quests || []).find(q => q.id === uData.active_quest_id);
            if (quest) {
                const prog = uData.active_quest_progress || 0, target = quest.target_value || 1;
                if (prog >= target) { questStatus.textContent = 'ГОТОВО'; questStatus.classList.add('metro-status-done'); questFill.style.width = '100%'; }
                else { questStatus.textContent = `${prog} / ${target}`; questStatus.classList.remove('metro-status-done'); questStatus.style.color = ''; questFill.style.width = `${(prog / target) * 100}%`; }
            } else {
                questStatus.textContent = '...';
            }
        }
    }
}

function updateShopTile(status) {
    const shopTile = document.getElementById('shortcut-shop');
    if (!shopTile) return;
    const safeStatus = status || 'none';
    shopTile.dataset.status = safeStatus;

    const stages = {
        creating: { label: 'ЗАЯВКА СОЗДАНА', sub: 'Ожидание...', icon: '<i class="fa-regular fa-clock"></i>', bg: 'linear-gradient(135deg,#6a11cb 0%,#2575fc 100%)' },
        sending: { label: 'ПРОВЕРКА АДМИНОМ', sub: 'Ожидайте...', icon: '<i class="fa-solid fa-hourglass-half fa-spin"></i>', bg: 'linear-gradient(135deg,#2AABEE,#229ED9)' },
        confirming: { label: 'ТРЕБУЕТ ДЕЙСТВИЯ', sub: 'Передайте скин!', icon: '<i class="fa-solid fa-fire fa-beat"></i>', bg: 'linear-gradient(135deg,#ff3b30,#ff9500)' },
        failed: { label: 'ОТМЕНЕНО', sub: 'Попробуйте снова', icon: '<i class="fa-solid fa-circle-xmark"></i>', bg: 'linear-gradient(135deg,#ff3b30 0%,#ff453a 100%)' }
    };
    const stage = stages[safeStatus];
    if (!stage) {
        shopTile.style.background = ''; shopTile.style.animation = '';
        shopTile.innerHTML = `<div class="metro-tile-bg-icon"><i class="fa-solid fa-cart-shopping"></i></div><div class="metro-content"><div class="metro-icon-main"><i class="fa-solid fa-cart-shopping"></i></div><span class="metro-label">Магазин</span><span class="metro-sublabel">Кейсы и предметы</span></div>`;
        return;
    }
    shopTile.style.background = stage.bg;
    shopTile.style.animation = safeStatus === 'confirming' ? 'statusPulse 2s infinite' : '';
    shopTile.innerHTML = `<div class="metro-tile-bg-icon" style="opacity:0.15">${stage.icon}</div><div class="metro-content"><div class="metro-icon-main" style="color:#fff;">${stage.icon}</div><span class="metro-label" style="color:#fff;">${stage.label}</span><span class="metro-sublabel" style="color:#fff;">${stage.sub}</span></div>`;
}

document.body.addEventListener('touchmove', (e) => {
    const isScrollable = e.target.closest('.main-content-scrollable, .modal-content, .case-contents-grid, .custom-confirm-box, #wl-tasks-list, .rfl-upg-box, .ci-text-card');
    if (!isScrollable && e.cancelable) e.preventDefault();
}, { passive: false });

function initSwipeTabs() {
    const mainContent = document.getElementById('main-content');
    if (!mainContent) return;
    let startX = 0, startY = 0;

    mainContent.addEventListener('touchstart', (e) => {
        if (e.target.closest('#main-slider-container, .r-game-area, .case-contents-grid')) return;
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
    }, { passive: true });

    mainContent.addEventListener('touchend', (e) => {
        if (!startX) return;
        const dx = startX - e.changedTouches[0].clientX;
        const dy = startY - e.changedTouches[0].clientY;
        if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) {
            const opts = Array.from(document.querySelectorAll('.toggle-option'));
            const idx = opts.findIndex(o => o.classList.contains('active'));
            if (dx > 0 && idx < opts.length - 1) opts[idx + 1].click();
            else if (dx < 0 && idx > 0) opts[idx - 1].click();
        }
        startX = 0; startY = 0;
    }, { passive: true });
}

function initPullToRefresh() {
    const content = document.getElementById('main-content');
    const ptr = document.getElementById('pull-to-refresh');
    if (!content || !ptr) return;
    let startY = 0, distance = 0, isPulling = false;

    content.addEventListener('touchstart', (e) => {
        if (content.scrollTop <= 0) {
            startY = e.touches[0].clientY;
            isPulling = true;
            content.style.transition = ptr.style.transition = 'none';
        }
    }, { passive: true });

    content.addEventListener('touchmove', (e) => {
        if (!isPulling) return;
        const diff = e.touches[0].clientY - startY;
        if (diff > 0 && content.scrollTop <= 0) {
            if (e.cancelable) e.preventDefault();
            distance = Math.min(150, Math.pow(diff, 0.85));
            content.style.transform = ptr.style.transform = `translateY(${distance}px)`;
        }
    }, { passive: false });

    content.addEventListener('touchend', () => {
        if (!isPulling) return;
        isPulling = false;
        content.style.transition = ptr.style.transition = 'transform 0.3s ease-out';
        if (distance > 80) {
            ptr.querySelector('i')?.classList.add('fa-spin');
            window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('success');
            AppCache.clearData();
            setTimeout(() => window.location.reload(), 400);
        } else {
            content.style.transform = ptr.style.transform = 'translateY(0)';
        }
        distance = 0;
    });
}

function initBottomSwipe() {
    const content = document.getElementById('main-content');
    if (!content) return;
    let startY = 0, isPullingBottom = false, wheelAcc = 0, wheelTimer = null, isAnimating = false, isWheelFrame = false;

    const triggerThemeSwitch = () => {
        if (isAnimating) return;
        isAnimating = true; isPullingBottom = false; wheelAcc = 0;
        window.Telegram?.WebApp?.HapticFeedback?.impactOccurred?.('heavy');

        const isLight = document.body.classList.toggle('light-theme');
        const darkWrap = document.getElementById('dark-wrapper');
        const lightWrap = document.getElementById('light-wrapper');
        const noTrans = [
            document.querySelector('.balance-pill'),
            document.querySelector('.balance-row'),
            document.querySelector('.glass-burger'),
            document.querySelector('.top-header .logo-title'),
            document.querySelector('.logo-subtitle'),
            ...document.querySelectorAll('.glass-burger span')
        ];
        noTrans.forEach(el => { if (el) el.style.transition = 'none'; });
        setTimeout(() => noTrans.forEach(el => { if (el) el.style.transition = ''; }), 50);

        if (darkWrap && lightWrap) {
            const hideEl = isLight ? darkWrap : lightWrap;
            const showEl = isLight ? lightWrap : darkWrap;
            hideEl.style.transition = showEl.style.transition = 'opacity 0.2s ease-in-out';
            hideEl.style.opacity = '0';
            setTimeout(() => {
                hideEl.style.display = 'none';
                showEl.style.display = 'block';
                content.scrollTop = 0;
                setTimeout(() => {
                    showEl.style.opacity = '1';
                    setTimeout(() => { isAnimating = false; }, 200);
                }, 50);
            }, 200);
        } else {
            isAnimating = false;
        }
    };

    const canSwipeBottom = () => {
        if (document.body.classList.contains('light-theme')) return true;
        const dash = document.getElementById('view-dashboard');
        return Boolean(dash && (dash.classList.contains('active') || getComputedStyle(dash).display !== 'none'));
    };

    content.addEventListener('touchmove', (e) => {
        if (isAnimating) return;
        const atBottom = (content.scrollHeight - content.scrollTop - content.clientHeight) < 10;
        if (atBottom) {
            if (!isPullingBottom) { startY = e.touches[0].clientY; isPullingBottom = true; }
            const diff = startY - e.touches[0].clientY;
            if (diff > 0) {
                if (canSwipeBottom()) {
                    if (e.cancelable) e.preventDefault();
                    if (diff > 40) triggerThemeSwitch();
                } else {
                    isPullingBottom = false;
                }
            }
        } else {
            isPullingBottom = false;
        }
    }, { passive: false });

    content.addEventListener('touchend', () => { isPullingBottom = false; });

    content.addEventListener('wheel', (e) => {
        if (isAnimating || isWheelFrame) return;
        isWheelFrame = true;
        requestAnimationFrame(() => {
            const atBottom = (content.scrollHeight - content.scrollTop - content.clientHeight) < 10;
            if (atBottom && e.deltaY > 0 && canSwipeBottom()) {
                if (e.cancelable) e.preventDefault();
                wheelAcc += e.deltaY;
                if (wheelAcc > 100) triggerThemeSwitch();
                clearTimeout(wheelTimer);
                wheelTimer = setTimeout(() => { wheelAcc = 0; }, 200);
            }
            isWheelFrame = false;
        });
    }, { passive: false });
}

function initSwipeHint() {
    if (document.body.classList.contains('desktop-platform') || document.body.classList.contains('desktop-mode') || getPlatformType() === 'pc') return;
    if (AppCache.getRaw('swipe_hint_seen')) return;
    const toggleContainer = document.querySelector('.toggle-container');
    if (!toggleContainer) return;

    const style = document.createElement('style');
    style.textContent = `@keyframes swipe-right-anim{0%,100%{transform:translateX(-4px);opacity:0.4}50%{transform:translateX(4px);opacity:1}}#swipe-hint-box i{animation:swipe-right-anim 1.5s infinite ease-in-out;color:#ffd700;font-size:12px;}`;
    document.head.appendChild(style);

    const hintEl = document.createElement('div');
    hintEl.id = 'swipe-hint-box';
    hintEl.innerHTML = `<span>Свапни вправо для переключения</span> <i class="fa-solid fa-arrow-right-long"></i>`;
    hintEl.style.cssText = 'text-align:center;font-size:9px;color:#8e8e93;margin:-2px 0 12px 0;font-weight:800;text-transform:uppercase;display:flex;align-items:center;justify-content:center;gap:6px;transition:opacity 0.3s ease;opacity:0;pointer-events:none;';
    toggleContainer.parentNode.insertBefore(hintEl, toggleContainer.nextSibling);
    requestAnimationFrame(() => setTimeout(() => { hintEl.style.opacity = '1'; }, 500));

    const hideHint = () => {
        if (hintEl.style.opacity === '0') return;
        hintEl.style.opacity = '0';
        setTimeout(() => { hintEl.remove(); style.remove(); }, 300);
        AppCache.setRaw('swipe_hint_seen', 'true', 'local');
    };
    let startX = 0;
    document.addEventListener('touchstart', e => { startX = e.touches[0].clientX; }, { passive: true });
    document.addEventListener('touchend', e => { if (Math.abs(e.changedTouches[0].clientX - startX) > 40) hideHint(); }, { passive: true });
    document.getElementById('mode-toggle')?.addEventListener('click', hideHint);
}

// ================================================================
// 9. СЛАЙДЕР, ПРОМО-БАННЕРЫ, АУКЦИОН И РОЗЫГРЫШИ
// ================================================================
function setupSlider() {
    const container = document.getElementById('main-slider-container');
    if (!container) return;
    container.style.minHeight = '130px';
    container.style.position = 'relative';

    const realSlides = container.querySelectorAll('.slide:not(#default-banner-slide)');
    const placeholder = document.getElementById('default-banner-slide');
    if (placeholder) placeholder.style.display = Array.from(realSlides).some(s => s.style.display !== 'none') ? 'none' : '';

    const allSlides = container.querySelectorAll('.slide');
    const visibleSlides = Array.from(allSlides).filter(s => s.style.display !== 'none');
    const sig = visibleSlides.map(s => s.dataset.promoSig || s.dataset.event || s.href || s.src).join('|');
    if (sig === lastSliderSignature && sliderAbortController) return;
    lastSliderSignature = sig;

    if (slideInterval) clearTimeout(slideInterval);
    if (sliderAbortController) sliderAbortController.abort();
    sliderAbortController = new AbortController();
    const { signal } = sliderAbortController;

    ['slide-prev-btn', 'slide-next-btn'].forEach(id => { const b = document.getElementById(id); if (b) b.style.display = 'none'; });

    if (!visibleSlides.length) { container.style.display = 'none'; return; }
    container.style.display = '';

    const wrapper = container.querySelector('.slider-wrapper');
    if (wrapper) Object.assign(wrapper.style, { display: 'block', position: 'relative', transform: 'none', width: '100%', height: '100%', minHeight: '130px' });

    visibleSlides.forEach(s => Object.assign(s.style, {
        position: 'absolute', top: '0', left: '0', width: '100%', height: '100%',
        opacity: '0', transition: 'opacity 0.6s ease', pointerEvents: 'none', zIndex: '1'
    }));

    const dotsContainer = container.querySelector('.slider-dots');
    if (dotsContainer) {
        Object.assign(dotsContainer.style, {
            display: visibleSlides.length > 1 ? 'flex' : 'none', position: 'absolute',
            top: '10px', right: '10px', bottom: 'auto', left: 'auto', justifyContent: 'flex-end',
            margin: '0', zIndex: '20', gap: '4px'
        });
        dotsContainer.innerHTML = '';
        visibleSlides.forEach((_, i) => {
            const dot = document.createElement('div');
            dot.className = 'mr-dot';
            Object.assign(dot.style, { width: '6px', height: '6px', borderRadius: '50%', background: 'rgba(255,255,255,0.2)', transition: 'all 0.3s ease', cursor: 'pointer' });
            dot.onclick = () => { showSlide(i); resetSlideInterval(); };
            dotsContainer.appendChild(dot);
        });
    }
    const dots = dotsContainer ? dotsContainer.querySelectorAll('.mr-dot') : [];

    function showSlide(index) {
        if (index >= visibleSlides.length) index = 0;
        if (index < 0) index = visibleSlides.length - 1;
        visibleSlides.forEach((s, i) => {
            const active = i === index;
            s.style.opacity = active ? '1' : '0';
            s.style.pointerEvents = active ? 'auto' : 'none';
            s.style.zIndex = active ? '5' : '1';
            if (dots[i]) {
                dots[i].style.background = active ? 'var(--primary-color,#ffd700)' : 'rgba(255,255,255,0.2)';
                dots[i].style.width = active ? '14px' : '6px';
                dots[i].style.borderRadius = active ? '4px' : '50%';
                dots[i].style.boxShadow = active ? '0 0 8px rgba(255,215,0,0.5)' : 'none';
            }
        });
        currentSlideIndex = index;
    }

    function resetSlideInterval() {
        clearTimeout(slideInterval);
        if (visibleSlides.length <= 1) return;
        const delay = visibleSlides[currentSlideIndex]?.classList.contains('promo-banner-slide') ? 10000 : 5000;
        slideInterval = setTimeout(() => { showSlide(currentSlideIndex + 1); resetSlideInterval(); }, delay);
    }

    let startX = 0, startY = 0, endX = 0, isSwiping = false;
    container.addEventListener('touchstart', (e) => {
        startX = e.touches[0].clientX; startY = e.touches[0].clientY; endX = startX; isSwiping = false;
    }, { passive: true, signal });
    container.addEventListener('touchmove', (e) => {
        if (!startX && !startY) return;
        const dx = startX - e.touches[0].clientX, dy = startY - e.touches[0].clientY;
        if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 10) {
            isSwiping = true;
            if (e.cancelable) { e.preventDefault(); e.stopPropagation(); }
        }
        endX = e.touches[0].clientX;
    }, { passive: false, signal });
    container.addEventListener('touchend', (e) => {
        if (isSwiping) {
            e.stopPropagation();
            const diff = startX - endX;
            if (Math.abs(diff) > 50) { showSlide(currentSlideIndex + (diff > 0 ? 1 : -1)); resetSlideInterval(); }
        }
        startX = startY = 0; isSwiping = false;
    }, { passive: true, signal });

    allSlides.forEach(s => { s.onclick = (e) => { if (isSwiping) { e.preventDefault(); e.stopPropagation(); return false; } }; });
    if (currentSlideIndex >= visibleSlides.length) currentSlideIndex = 0;
    showSlide(currentSlideIndex);
    resetSlideInterval();
}

window.copyPromoCode = async function(event, code, btnEl) {
    event?.preventDefault(); event?.stopPropagation();
    if (!code) return;
    let copied = false;
    try { if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(code); copied = true; } } catch {}
    if (!copied) {
        try {
            const ta = document.createElement('textarea');
            ta.value = code; ta.style.cssText = 'position:fixed;top:-9999px;opacity:0;';
            document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
        } catch {}
    }
    window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('success');
    if (btnEl) {
        const oldHtml = btnEl.innerHTML;
        btnEl.innerHTML = '<i class="fa-solid fa-check" style="color:#34c759;"></i>';
        setTimeout(() => { btnEl.innerHTML = oldHtml; }, 1500);
    }
};

window.openPromoPartnerLink = function(event, url) {
    event?.preventDefault(); event?.stopPropagation();
    if (!url) return;
    window.Telegram?.WebApp?.HapticFeedback?.impactOccurred?.('light');
    if (window.Telegram?.WebApp?.openLink) window.Telegram.WebApp.openLink(url);
    else window.open(url, '_blank');
};

window.quickActivatePromo = function(event, code) {
    event?.preventDefault(); event?.stopPropagation();
    if (typeof window.openCouponModal === 'function') {
        window.openCouponModal();
        const input = document.getElementById('coupon-input');
        if (input) input.value = code;
    }
};

window._promoSubState = 'unknown';
window._lastPromoBanners = [];
window._promoWaitingSubReturn = false;

window.checkPromoSubscription = async function(force = false) {
    if (userData?.is_admin) { window._promoSubState = 'subscribed'; return; }
    if (window._promoSubState === 'checking') return;
    if (!force && (window._promoSubState === 'subscribed' || window._promoSubState === 'unsubscribed')) return;
    window._promoSubState = 'checking';
    try {
        const res = await makeApiRequest('/api/v1/user/check_subscription', {}, 'POST', true);
        window._promoSubState = res?.is_subscribed ? 'subscribed' : 'unsubscribed';
    } catch {
        window._promoSubState = 'unsubscribed';
    }
    if (window._lastPromoBanners.length > 0) {
        renderPromoBanners(window._lastPromoBanners);
        setupSlider();
    }
};

window.openPromoChannelSub = function(event) {
    event?.preventDefault(); event?.stopPropagation();
    window._promoWaitingSubReturn = true;
    window.Telegram?.WebApp?.HapticFeedback?.impactOccurred?.('light');
    if (window.Telegram?.WebApp?.openTelegramLink) window.Telegram.WebApp.openTelegramLink('https://t.me/hatelove_ttv');
    else window.open('https://t.me/hatelove_ttv', '_blank');
};

window.recheckPromoSub = async function(event, btnEl) {
    event?.preventDefault(); event?.stopPropagation();
    if (btnEl) btnEl.innerHTML = '<i class="fa-solid fa-spinner fa-spin" style="font-size:9px;"></i>';
    await window.checkPromoSubscription(true);
};

if (!window._promoSubReturnListenerAdded) {
    window._promoSubReturnListenerAdded = true;
    const onReturnFromChannel = () => {
        if (!document.hidden && window._promoWaitingSubReturn && window._promoSubState !== 'subscribed') {
            window._promoWaitingSubReturn = false;
            window.checkPromoSubscription(true);
        }
    };
    document.addEventListener('visibilitychange', onReturnFromChannel);
    window.addEventListener('focus', onReturnFromChannel);
}

function renderPromoBanners(banners) {
    const wrapper = document.querySelector('#main-slider-container .slider-wrapper');
    if (!wrapper) return;
    window._lastPromoBanners = Array.isArray(banners) ? banners : [];
    const oldSlides = wrapper.querySelectorAll('.promo-banner-slide');
    const hadOld = oldSlides.length > 0;
    oldSlides.forEach(el => el.remove());

    if (hadOld || window._lastPromoBanners.length > 0) lastSliderSignature = '';
    if (!window._lastPromoBanners.length) return;

    const isAdmin = Boolean(userData?.is_admin);
    if (isAdmin) window._promoSubState = 'subscribed';
    else if (window._promoSubState === 'unknown') window.checkPromoSubscription(false);

    const isSub = isAdmin || window._promoSubState === 'subscribed';
    const isChecking = !isAdmin && (window._promoSubState === 'checking' || window._promoSubState === 'unknown');
    const frag = document.createDocumentFragment();

    window._lastPromoBanners.forEach(b => {
        const isPartner = b.type === 'partner';
        const safeCode = escapeHTML(b.code || '');
        const safeSub = escapeHTML(b.title || (isPartner ? 'Бонус на TopSkin' : 'Бесплатный кейс в HATElavka'));
        const safeUrl = (b.target_url || '').replace(/'/g, "\\'");
        const safeJsCode = (b.code || '').replace(/'/g, "\\'");
        const t = isPartner
            ? { accent: '#ff8a1f', bg: 'rgba(18,12,8,0.52)', border: 'rgba(255,138,31,0.38)', shadow: '0 4px 14px rgba(0,0,0,0.4),inset 0 1px 0 rgba(255,190,130,0.16)', btn: 'linear-gradient(135deg,#ff9924 0%,#ff5a00 100%)' }
            : { accent: '#ffd700', bg: 'rgba(16,15,10,0.52)', border: 'rgba(255,215,0,0.36)', shadow: '0 4px 14px rgba(0,0,0,0.4),inset 0 1px 0 rgba(255,235,150,0.16)', btn: 'linear-gradient(135deg,#ffe047 0%,#ffaa00 100%)' };
        const imgUrl = b.image_url || (isPartner ? '/static/topskin-banner_menu.webp' : '/static/hatelavka-banner_menu.webp');
        const pillStyle = `background:${t.bg};border:1px solid ${t.border};box-shadow:${t.shadow};`;

        let subInfoHtml = '';
        if (isPartner) {
            subInfoHtml = `<div class="promo-subinfo" style="color:#ff8a1f;">${b.limit_label ? escapeHTML(b.limit_label) + ' • ' : ''}${escapeHTML(b.disclaimer || 'Лимит ограничен')}</div>`;
        } else {
            const used = Number(b.activations_count || 0), max = b.max_activations ? Number(b.max_activations) : null;
            const isOut = max !== null && used >= max;
            const txt = max !== null ? (isOut ? 'Активации закончились' : `Активаций: ${used} / ${max}`) : `Активаций: ${used}`;
            subInfoHtml = `<div class="promo-subinfo" style="color:${isOut ? '#ff453a' : '#ffd700'};"><i class="fa-solid ${isOut ? 'fa-circle-xmark' : 'fa-fire'}" style="margin-right:3px;"></i>${txt}</div>`;
        }

        let codeZone = '';
        if (isSub) {
            const actBtn = isPartner
                ? `<button type="button" class="promo-action-btn" onclick="openPromoPartnerLink(event,'${safeUrl}')" style="background:${t.btn};">${escapeHTML(b.cta_text || 'Сайт')} <i class="fa-solid fa-arrow-up-right-from-square"></i></button>`
                : `<button type="button" class="promo-action-btn" onclick="quickActivatePromo(event,'${safeJsCode}')" style="background:${t.btn};"><i class="fa-solid fa-bolt"></i> Ввести</button>`;
            codeZone = `<div class="promo-code-pill" style="${pillStyle}"><span class="promo-code-text">${safeCode}</span><button type="button" class="promo-icon-btn" onclick="copyPromoCode(event,'${safeJsCode}',this)"><i class="fa-regular fa-copy"></i></button>${actBtn}</div>`;
        } else if (isChecking) {
            codeZone = `<div class="promo-code-pill" style="${pillStyle}padding:5px 10px;font-size:9px;font-weight:700;color:rgba(255,255,255,0.85);"><i class="fa-solid fa-spinner fa-spin" style="color:${t.accent};"></i> Проверка...</div>`;
        } else {
            codeZone = `<div class="promo-lock-hint"><i class="fa-solid fa-lock" style="color:${t.accent};margin-right:3px;"></i>Код только для участников канала</div><div class="promo-code-pill" style="${pillStyle}padding-left:3px;"><button type="button" class="promo-action-btn" onclick="openPromoChannelSub(event)" style="background:${t.btn};"><i class="fa-brands fa-telegram"></i> Подписаться</button><button type="button" class="promo-icon-btn" onclick="recheckPromoSub(event,this)" title="Проверить подписку"><i class="fa-solid fa-rotate-right"></i></button></div>`;
        }

        const slide = document.createElement('div');
        slide.className = 'slide promo-banner-slide';
        slide.dataset.event = `promo_${b.id}`;
        slide.dataset.promoSig = `promo_${b.id}_${b.code}_${b.activations_count || 0}_${window._promoSubState}`;
        slide.innerHTML = `<img class="promo-bg-img" src="${escapeHTML(imgUrl)}" alt=""><div class="promo-overlay"><div class="promo-content"><div class="promo-kicker" style="color:${t.accent};">Бесплатное открытие кейса!</div><div class="promo-title">${safeSub}</div>${codeZone}${subInfoHtml}</div></div>`;
        frag.appendChild(slide);
    });
    wrapper.prepend(frag);
}

const RARITY_COLORS = {
    common: '#b0c3d9', uncommon: '#5e98d9', rare: '#4b69ff',
    mythical: '#8847ff', legendary: '#d32ce6', ancient: '#eb4b4b', immortal: '#e4ae39'
};

function initDynamicAuction(preloadedData = null) {
    const container = document.getElementById('auction-card-container');
    if (!container) return;
    container.style.minHeight = '120px';

    const renderAuction = (data) => {
        const arr = Array.isArray(data) ? data : (data?.auctions || data?.active_auctions || data?.data || []);
        const active = arr.find(a => !a.ended_at);
        const sig = active ? `${active.id}_${active.current_highest_bid}` : 'empty';
        if (container.dataset.signature === sig) return;
        container.dataset.signature = sig;

        if (!active) {
            container.innerHTML = `<div class="auction-content" style="width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;opacity:0.4;"><i class="fa-solid fa-gavel" style="font-size:24px;color:#ff9500;margin-bottom:4px;"></i><span style="font-size:11px;font-weight:800;text-transform:uppercase;line-height:1.4;">Нет лотов</span></div>`;
            return;
        }
        const name = (active.title || 'Секретный лот').replace(/StatTrak™?/g, 'ST.');
        const rgb = hexToRgb(RARITY_COLORS[active.rarity || 'mythical'] || '#ff9500', '255, 149, 0');
        container.innerHTML = `<div style="width:100%;height:100%;display:flex;flex-direction:column;align-items:center;padding:8px 6px;background:linear-gradient(135deg,rgba(${rgb},0.12) 0%,#1c1c1e 80%);position:relative;overflow:hidden;box-sizing:border-box;border-radius:18px;">
            <div style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);width:80px;height:80px;background:rgba(${rgb},0.15);filter:blur(20px);border-radius:50%;z-index:0;pointer-events:none;"></div>
            <div style="z-index:3;text-align:center;width:100%;"><div style="font-size:8px;font-weight:800;color:#fff;line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHTML(name)}</div></div>
            <div style="flex:1 1 0;min-height:0;display:flex;align-items:center;justify-content:center;width:100%;position:relative;z-index:2;margin:6px 0;transform:scale(1.15) translateY(8px);"><img src="${escapeHTML(active.image_url || '')}" style="max-height:100%;max-width:100%;object-fit:contain;filter:drop-shadow(0 6px 10px rgba(0,0,0,0.6));animation:floatSkin 4s ease-in-out infinite;"></div>
            <div style="z-index:3;width:100%;display:flex;justify-content:center;margin-top:auto;"><div class="mini-raffle-cta" style="font-weight:bold;font-size:11px;text-transform:uppercase;width:95%;height:24px;border-radius:100px;background:#ffd700;color:#000;position:relative;overflow:hidden;padding:0;"><div class="auction-button-wrapper" style="position:relative;width:100%;height:100%;"><div class="anim-state-bid">СТАВКА: ${active.current_highest_bid || 0} <i class="fa-solid fa-ticket" style="font-size:10px;"></i></div><div class="anim-state-action">УЧАСТВОВАТЬ <i class="fa-solid fa-arrow-right"></i></div></div></div></div>
        </div>`;
    };

    if (preloadedData) return renderAuction(preloadedData);
    const boot = AppCache.getBootstrap();
    renderAuction(boot?.auctions || boot?.active_auctions || []);
}

let raffleSlideInterval = null;
let raffleTimersInterval = null;

async function initDynamicRaffleSlider(preloadedData = null) {
    const container = document.getElementById('mini-raffle-slider');
    if (!container) return;
    Object.assign(container.style, { minHeight: '84px', display: 'flex', flexDirection: 'column', justifyContent: 'center' });

    if (!container.dataset.signature && (!container.innerHTML.trim() || container.innerHTML.includes('РОЗЫГРЫШИ'))) {
        container.innerHTML = '<div style="width:100%;text-align:center;opacity:0.5;"><i class="fa-solid fa-spinner fa-spin" style="color:#ffd700;font-size:16px;"></i></div>';
    }

    const renderRaffles = async (data) => {
        const arr = Array.isArray(data) ? data : (data?.raffles || data?.data || []);
        const active = arr.filter(r => r.status === 'active').slice(0, 5);
        const sig = JSON.stringify(active.map(r => ({ id: r.id, p: r.participants_count })));
        if (container.dataset.signature === sig) return;
        container.dataset.signature = sig;

        if (raffleTimersInterval) clearInterval(raffleTimersInterval);
        if (raffleSlideInterval) clearInterval(raffleSlideInterval);

        if (!active.length) {
            container.innerHTML = '<div style="width:100%;text-align:center;opacity:0.3;"><span style="font-size:11px;font-weight:800;color:#fff;text-transform:uppercase;line-height:1.4;">Нет активных</span></div>';
            return;
        }

        const imgs = active.map(r => r.settings?.card_image || r.settings?.prize_image).filter(Boolean);
        if (imgs.length) await preloadImages(imgs);

        container.innerHTML = active.map((raffle, idx) => {
            const s = raffle.settings || {};
            const img = s.card_image || s.prize_image || '';
            const color = s.rarity_color || '#ffd700';
            const prizeName = (s.prize_name || 'Секретный приз').replace(/StatTrak™?/g, 'ST.');
            const dots = active.map((_, di) => `<div class="mr-dot ${di === idx ? 'active' : ''}" style="width:6px;height:6px;border-radius:50%;background:${di === idx ? color : 'rgba(255,255,255,0.2)'};transition:background 0.3s;"></div>`).join('');
            return `<div class="mini-raffle-slide ${idx === 0 ? 'active' : ''}" style="--rarity-rgb:${hexToRgb(color)};">
                <div class="mini-raffle-info" style="display:flex;flex-direction:column;justify-content:center;line-height:1.4;">
                    <div class="mini-raffle-name">${escapeHTML(prizeName)}</div>
                    <div class="mini-raffle-stats" style="font-size:10px;margin-bottom:4px;"><span style="color:${color};">${escapeHTML(s.skin_quality || 'FT')}</span> • <span style="opacity:0.8;"><i class="fa-solid fa-users"></i> ${raffle.participants_count || 0}</span></div>
                    <div class="mini-raffle-timer raffle-mini-timer-dyn" data-endtime="${raffle.end_time}"><span>00</span><div class="timer-sep">:</div><span>00</span><div class="timer-sep">:</div><span>00</span></div>
                    <div class="mini-raffle-cta" style="margin-top:6px;font-weight:bold;font-size:11px;">Участвовать <i class="fa-solid fa-arrow-right"></i></div>
                </div><img src="${img}" class="mini-raffle-img"><div class="mr-dots-container">${dots}</div>
            </div>`;
        }).join('');
        container.style.opacity = '1';

        const updateTimers = () => {
            container.querySelectorAll('.raffle-mini-timer-dyn').forEach(el => {
                const diff = new Date(el.dataset.endtime) - Date.now();
                if (diff <= 0) { el.innerHTML = "<span style='color:#ff3b30;font-size:10px;'>ЗАВЕРШЕН</span>"; return; }
                const d = Math.floor(diff / 86400000), h = Math.floor((diff / 3600000) % 24), m = Math.floor((diff / 60000) % 60), s = Math.floor((diff / 1000) % 60);
                const spans = el.querySelectorAll('span');
                if (spans.length === 3) {
                    spans[0].innerText = d > 0 ? `${d}д ${String(h).padStart(2, '0')}` : String(h).padStart(2, '0');
                    spans[1].innerText = String(m).padStart(2, '0');
                    spans[2].innerText = String(s).padStart(2, '0');
                }
            });
        };
        updateTimers();
        raffleTimersInterval = setInterval(updateTimers, 1000);

        const slides = container.querySelectorAll('.mini-raffle-slide');
        if (slides.length > 1) {
            let cur = 0;
            raffleSlideInterval = setInterval(() => {
                slides[cur]?.classList.remove('active');
                cur = (cur + 1) % slides.length;
                slides[cur]?.classList.add('active');
            }, 4000);
        }
    };

    if (preloadedData) return renderRaffles(preloadedData);
    const boot = AppCache.getBootstrap();
    renderRaffles(boot?.raffles || []);
}

// ================================================================
// 10. WEB-АВТОРИЗАЦИЯ И ЗАЩИТНЫЕ МОДАЛКИ
// ================================================================
window.loginWithTwitchWeb = async function(btnEl) {
    const orig = btnEl ? btnEl.innerHTML : '';
    if (btnEl) { btnEl.disabled = true; btnEl.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Переход на Twitch...'; }
    try {
        const currentPath = window.location.pathname === '/' ? '/menu' : window.location.pathname;
        const res = await fetch(`/api/v1/auth/twitch_web/login?redirect=${encodeURIComponent(currentPath)}`, { cache: 'no-store' });
        const data = await res.json();
        if (data.url) window.location.href = data.url;
        else throw new Error(data.detail || 'Не удалось получить ссылку авторизации');
    } catch (e) {
        customAlert('Ошибка входа через Twitch: ' + e.message);
        if (btnEl) { btnEl.disabled = false; btnEl.innerHTML = orig; }
    }
};

window.logoutWebUser = function() {
    AppCache.remove('tg_web_auth_token');
    AppCache.clearData();
    window.location.reload();
};

window.showWebAuthModal = function() {
    const env = detectEnvironmentSync();
    const isAndroidWV = /Android.*(;\s*wv\)|Version\/\d+\.\d+)/i.test(navigator.userAgent || '');
    if (env.isTelegramApp || env.isVkApp || isAndroidWV || window.Telegram?.WebApp?.initData || window.webkit?.messageHandlers?.performAction || typeof window.TelegramWebviewProxy !== 'undefined' || typeof window.TelegramWebview !== 'undefined' || AppCache.getRaw('hatelavka_is_tg_session', 'session') === 'true') {
        document.body.classList.remove('browser-mode');
        document.body.classList.add('tg-mode');
        return;
    }
    if (document.getElementById('web-auth-modal')) return;

    const overlay = document.createElement('div');
    overlay.id = 'web-auth-modal';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(4,4,7,0.88);z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);opacity:0;transition:opacity 0.25s ease;';
    overlay.innerHTML = `<div class="custom-confirm-box" style="padding:24px 20px 20px;width:100%;max-width:340px;background:linear-gradient(180deg,#1f1f24 0%,#151518 100%);border-radius:20px;border:1px solid rgba(145,70,255,0.35);text-align:center;box-shadow:0 16px 48px rgba(0,0,0,0.85),0 0 24px rgba(145,70,255,0.14);font-family:-apple-system,BlinkMacSystemFont,'SF Pro Display','Segoe UI',Roboto,sans-serif;">
        <div style="display:flex;justify-content:center;align-items:center;gap:12px;margin-bottom:14px;">
            <div style="width:52px;height:52px;border-radius:16px;background:rgba(145,70,255,0.14);border:1px solid rgba(145,70,255,0.4);display:flex;align-items:center;justify-content:center;box-shadow:0 0 18px rgba(145,70,255,0.22);"><i class="fa-brands fa-twitch" style="font-size:24px;color:#9146ff;"></i></div>
            <div style="color:#71717a;font-size:12px;font-weight:800;">ИЛИ</div>
            <div style="width:52px;height:52px;border-radius:16px;background:rgba(42,171,238,0.14);border:1px solid rgba(42,171,238,0.4);display:flex;align-items:center;justify-content:center;box-shadow:0 0 18px rgba(42,171,238,0.22);"><i class="fa-brands fa-telegram" style="font-size:24px;color:#2AABEE;"></i></div>
        </div>
        <h3 style="color:#fff;font-size:18px;margin:0 0 8px 0;font-weight:900;letter-spacing:-0.2px;">Добро пожаловать в <span style="color:#fbbf24;">HATElavka</span></h3>
        <div style="font-size:12px;color:#d4d4d8;line-height:1.45;margin-bottom:18px;">Выберите способ входа. При входе через <b style="color:#c084fc;">Twitch</b> баланс, билеты и скины синхронизируются автоматически!</div>
        <button onclick="loginWithTwitchWeb(this)" style="width:100%;padding:13px 16px;background:linear-gradient(135deg,#9146ff 0%,#6d28d9 100%);color:#fff;border:1px solid rgba(196,181,253,0.4);border-radius:12px;font-weight:800;font-size:13px;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px;box-shadow:0 6px 20px rgba(145,70,255,0.35);margin-bottom:10px;"><i class="fa-brands fa-twitch" style="font-size:17px;"></i> Войти через Twitch</button>
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px;"><div style="flex-grow:1;height:1px;background:rgba(255,255,255,0.08);"></div><span style="font-size:10px;color:#71717a;font-weight:700;text-transform:uppercase;">или через Telegram</span><div style="flex-grow:1;height:1px;background:rgba(255,255,255,0.08);"></div></div>
        <a href="https://t.me/HATElavka_bot" target="_blank" style="box-sizing:border-box;text-decoration:none;width:100%;padding:13px 16px;background:rgba(42,171,238,0.14);color:#38bdf8;border:1px solid rgba(42,171,238,0.38);border-radius:12px;font-weight:800;font-size:13px;display:flex;align-items:center;justify-content:center;gap:8px;margin-bottom:8px;"><i class="fa-brands fa-telegram" style="font-size:17px;"></i> Открыть в Telegram</a>
        <button id="close-web-auth-btn" style="width:100%;padding:11px;background:rgba(255,255,255,0.06);color:#a1a1aa;border:1px solid rgba(255,255,255,0.08);border-radius:12px;font-weight:600;font-size:12px;cursor:pointer;">Посмотреть сайт как гость</button>
    </div>`;
    document.body.appendChild(overlay);
    requestAnimationFrame(() => { overlay.style.opacity = '1'; });
    overlay.querySelector('#close-web-auth-btn').onclick = () => {
        AppCache.setRaw('web_guest_dismissed', 'true', 'session');
        overlay.style.opacity = '0';
        setTimeout(() => overlay.remove(), 220);
    };
};

document.addEventListener('click', (e) => {
    if (document.body.classList.contains('browser-mode') && !AppCache.getRaw('tg_web_auth_token')) {
        if (e.target.closest('#user-avatar, #fullName, a[href="/profile"]')) {
            e.preventDefault(); e.stopPropagation();
            window.showWebAuthModal();
        }
    }
}, true);

window.onTelegramWebAuth = function(user) {
    AppCache.setRaw('tg_web_auth_token', new URLSearchParams(user).toString(), 'local');
    AppCache.clearData();
    document.getElementById('web-auth-modal')?.remove();
    window.location.reload();
};

window.showUnifiedNoticeModal = function({
    id = 'unified-notice-modal',
    icon = 'fa-solid fa-circle-exclamation',
    accent = '#fbbf24',
    title = 'Внимание',
    subtitle = '',
    bodyHtml = '',
    primaryText = 'Понятно',
    primaryBg = null,
    onPrimary = null,
    secondaryText = null,
    onSecondary = null,
    onClose = null,
    haptic = 'warning'
}) {
    document.getElementById(id)?.remove();
    lockAppScroll();

    const rgb = hexToRgb(accent, '251, 191, 36');
    const btnBg = primaryBg || `linear-gradient(135deg, rgba(${rgb}, 0.9) 0%, rgba(${rgb}, 0.68) 100%)`;
    const btnTextColor = ['#fbbf24', '#ffd700', '#ffcc00'].includes(accent.toLowerCase()) ? '#000' : '#fff';

    const overlay = document.createElement('div');
    overlay.id = id;
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(4,4,7,0.88);z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);opacity:0;transition:opacity 0.25s ease;';
    overlay.innerHTML = `<div class="custom-confirm-box" style="padding:24px 20px 20px;width:100%;max-width:340px;background:linear-gradient(180deg,#1f1f24 0%,#151518 100%);border-radius:20px;border:1px solid rgba(${rgb},0.35);text-align:center;box-shadow:0 16px 48px rgba(0,0,0,0.85),0 0 24px rgba(${rgb},0.12);font-family:-apple-system,BlinkMacSystemFont,'SF Pro Display','Segoe UI',Roboto,sans-serif;">
        <div style="width:56px;height:56px;margin:0 auto 14px;border-radius:16px;background:rgba(${rgb},0.14);border:1px solid rgba(${rgb},0.4);display:flex;align-items:center;justify-content:center;box-shadow:0 0 20px rgba(${rgb},0.22);">
            <i class="${icon}" style="font-size:26px;color:${accent};"></i>
        </div>
        <h3 style="color:#fff;font-size:18px;margin:0 0 8px;font-weight:900;letter-spacing:-0.2px;">${title}</h3>
        ${subtitle ? `<div style="font-size:12px;color:#d4d4d8;line-height:1.45;margin-bottom:14px;">${subtitle}</div>` : ''}
        ${bodyHtml}
        <button type="button" id="${id}-primary" style="width:100%;padding:13px 16px;background:${btnBg};color:${btnTextColor};border:1px solid rgba(${rgb},0.45);border-radius:12px;font-size:13px;font-weight:800;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px;box-shadow:0 6px 20px rgba(${rgb},0.25);${secondaryText ? 'margin-bottom:8px;' : ''}">${primaryText}</button>
        ${secondaryText ? `<button type="button" id="${id}-secondary" style="width:100%;background:rgba(255,255,255,0.06);color:#a1a1aa;border:1px solid rgba(255,255,255,0.08);border-radius:12px;padding:11px;font-size:12px;font-weight:600;cursor:pointer;">${secondaryText}</button>` : ''}
    </div>`;

    document.body.appendChild(overlay);
    requestAnimationFrame(() => { overlay.style.opacity = '1'; });
    if (haptic) window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.(haptic);

    const close = () => {
        overlay.style.opacity = '0';
        setTimeout(() => {
            overlay.remove();
            unlockAppScroll();
            onClose?.();
        }, 220);
    };

    overlay.querySelector(`#${id}-primary`).onclick = () => {
        if (onPrimary) onPrimary(close);
        else close();
    };
    const secBtn = overlay.querySelector(`#${id}-secondary`);
    if (secBtn) {
        secBtn.onclick = () => {
            if (onSecondary) onSecondary(close);
            else close();
        };
    }
    overlay.onclick = (e) => { if (e.target === overlay) close(); };
    return { overlay, close };
};

window.showTrustLimitModal = function() {
    window.showUnifiedNoticeModal({
        id: 'trust-limit-modal',
        icon: 'fa-solid fa-shield-halved',
        accent: '#ff453a',
        title: 'Лимит выводов достигнут',
        subtitle: 'Не переживай, <b style="color:#fff;">скин ты не потеряешь</b> — он надёжно сохранён в инвентаре.',
        bodyHtml: `<div style="background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);border-radius:12px;padding:12px;margin-bottom:16px;text-align:left;font-size:11.5px;color:#e4e4e7;line-height:1.45;display:flex;flex-direction:column;gap:8px;">
            <div>Нажми <b style="color:#fff;">«Закрыть»</b>, чтобы оставить скин до снятия лимита, либо выбери <b style="color:#fbbf24;">«Продать за билеты»</b>.</div>
            <div style="color:#a1a1aa;font-size:11px;border-top:1px solid rgba(255,255,255,0.07);padding-top:8px;"><i class="fa-solid fa-circle-info" style="color:#38bdf8;margin-right:4px;"></i> Инвентарь открывается по клику на <b style="color:#e4e4e7;">Аватарку</b> или меню (<i class="fa-solid fa-bars"></i>).</div>
        </div>`,
        primaryText: 'Всё понятно'
    });
};

window.showBudgetLimitModal = function(message) {
    window.showUnifiedNoticeModal({
        id: 'budget-limit-modal',
        icon: 'fa-solid fa-wallet',
        accent: '#ff9500',
        title: 'Бюджет ограничен',
        subtitle: escapeHTML(message || 'Дневной бюджет открытий временно исчерпан. Попробуй позже.'),
        bodyHtml: `<div style="background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);border-radius:12px;padding:11px 12px;margin-bottom:16px;text-align:left;font-size:11.5px;color:#d4d4d8;line-height:1.45;">
            <i class="fa-solid fa-circle-info" style="color:#fbbf24;margin-right:5px;"></i> Баланс не списан! Дождись отката таймера.
        </div>`,
        primaryText: 'Понятно'
    });
};

window.showCaseErrorModal = function(title, message, accent = '#ff453a', icon = 'fa-solid fa-circle-exclamation') {
    window.showUnifiedNoticeModal({
        id: 'case-error-modal',
        icon,
        accent,
        title,
        subtitle: escapeHTML(message || 'Не удалось выполнить действие.'),
        primaryText: 'Понятно',
        haptic: 'error'
    });
};

window.hasShownBotAuthWarning = false;
window.showBotAuthWarning = function() {
    if (window.hasShownBotAuthWarning || document.getElementById('bot-auth-modal')) return;
    window.hasShownBotAuthWarning = true;
    lockAppScroll();

    let waitingReturn = false;

    const overlay = document.createElement('div');
    overlay.id = 'bot-auth-modal';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(4,4,7,0.88);z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);opacity:0;transition:opacity 0.25s ease;';
    overlay.innerHTML = `<div class="custom-confirm-box" style="padding:24px 20px 20px;width:100%;max-width:340px;background:linear-gradient(180deg,#1f1f24 0%,#151518 100%);border-radius:20px;border:1px solid rgba(42,171,238,0.35);text-align:center;box-shadow:0 16px 48px rgba(0,0,0,0.85),0 0 24px rgba(42,171,238,0.12);font-family:-apple-system,BlinkMacSystemFont,'SF Pro Display','Segoe UI',Roboto,sans-serif;">
        <div style="width:56px;height:56px;margin:0 auto 14px;border-radius:16px;background:rgba(42,171,238,0.14);border:1px solid rgba(42,171,238,0.4);display:flex;align-items:center;justify-content:center;box-shadow:0 0 20px rgba(42,171,238,0.25);">
            <i class="fa-solid fa-robot" style="font-size:26px;color:#2AABEE;"></i>
        </div>
        <h3 style="color:#fff;font-size:18px;margin:0 0 8px;font-weight:900;letter-spacing:-0.2px;">Запусти основного бота</h3>
        <div style="font-size:12px;color:#d4d4d8;line-height:1.45;margin-bottom:14px;">
            Бот <b style="color:#38bdf8;">@HATElavka_bot</b> ещё не знает твой профиль — без запуска система не может синхронизировать баланс, списать купон или выдать скин.
        </div>
        <div style="background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);border-radius:12px;padding:12px;margin-bottom:16px;text-align:left;font-size:11.5px;color:#e4e4e7;line-height:1.45;display:flex;flex-direction:column;gap:8px;">
            <div style="display:flex;align-items:flex-start;gap:8px;">
                <span style="min-width:18px;height:18px;border-radius:50%;background:rgba(42,171,238,0.22);color:#38bdf8;font-size:10px;font-weight:800;display:inline-flex;align-items:center;justify-content:center;margin-top:1px;">1</span>
                <span>Нажми кнопку ниже — откроется <b style="color:#fff;">@HATElavka_bot</b> и команда <b style="color:#fbbf24;">/start</b> отправится автоматически.</span>
            </div>
            <div style="display:flex;align-items:flex-start;gap:8px;">
                <span style="min-width:18px;height:18px;border-radius:50%;background:rgba(42,171,238,0.22);color:#38bdf8;font-size:10px;font-weight:800;display:inline-flex;align-items:center;justify-content:center;margin-top:1px;">2</span>
                <span>Вернись обратно в приложение — профиль обновится сам, и можно сразу открывать кейс.</span>
            </div>
        </div>
        <div id="bot-auth-status" style="display:none;font-size:11px;color:#38bdf8;font-weight:700;margin-bottom:10px;"></div>
        <button type="button" id="go-to-main-bot-btn" style="width:100%;padding:14px 16px;background:linear-gradient(135deg,#2AABEE 0%,#1d8ed1 100%);color:#fff;border:1px solid rgba(125,211,252,0.45);border-radius:12px;font-size:13px;font-weight:800;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px;box-shadow:0 6px 20px rgba(42,171,238,0.35);margin-bottom:8px;">
            <i class="fa-brands fa-telegram" style="font-size:17px;"></i> Запустить @HATElavka_bot
        </button>
        <button type="button" id="close-bot-auth-btn" style="width:100%;background:rgba(255,255,255,0.06);color:#a1a1aa;border:1px solid rgba(255,255,255,0.08);border-radius:12px;padding:11px;font-size:12px;font-weight:600;cursor:pointer;">
            Закрыть
        </button>
    </div>`;

    document.body.appendChild(overlay);
    requestAnimationFrame(() => { overlay.style.opacity = '1'; });
    window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('warning');

    const statusEl = overlay.querySelector('#bot-auth-status');

    const onReturnFromBot = async () => {
        if (document.hidden || !waitingReturn) return;
        waitingReturn = false;
        if (statusEl) {
            statusEl.style.display = 'block';
            statusEl.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Синхронизируем профиль...';
        }
        try {
            if (typeof checkBalance === 'function') await checkBalance(true, true);
            await refreshDataSilently(true);
        } catch {}
        window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('success');
        closeModal();
    };

    const closeModal = () => {
        document.removeEventListener('visibilitychange', onReturnFromBot);
        window.removeEventListener('focus', onReturnFromBot);
        overlay.style.opacity = '0';
        setTimeout(() => {
            overlay.remove();
            unlockAppScroll();
            window.hasShownBotAuthWarning = false;
        }, 250);
    };

    document.addEventListener('visibilitychange', onReturnFromBot);
    window.addEventListener('focus', onReturnFromBot);

    overlay.querySelector('#go-to-main-bot-btn').onclick = () => {
        waitingReturn = true;
        window.Telegram?.WebApp?.HapticFeedback?.impactOccurred?.('medium');
        const url = 'https://t.me/HATElavka_bot?start=auth';
        if (window.Telegram?.WebApp?.openTelegramLink) Telegram.WebApp.openTelegramLink(url);
        else window.open(url, '_blank');
    };

    overlay.querySelector('#close-bot-auth-btn').onclick = closeModal;
    overlay.onclick = (e) => { if (e.target === overlay) closeModal(); };
};

window.showSecurityBlock = function(message) {
    lockAppScroll();
    document.getElementById('security-trade-modal')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'security-trade-modal';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(4,4,7,0.88);z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);opacity:0;transition:opacity 0.25s ease;';
    overlay.innerHTML = `<div class="custom-confirm-box" style="padding:24px 20px 20px;width:100%;max-width:340px;background:linear-gradient(180deg,#1f1f24 0%,#151518 100%);border-radius:20px;border:1px solid rgba(255,69,58,0.35);text-align:center;box-shadow:0 16px 48px rgba(0,0,0,0.85),0 0 24px rgba(255,69,58,0.12);font-family:-apple-system,BlinkMacSystemFont,'SF Pro Display','Segoe UI',Roboto,sans-serif;">
        <div style="width:56px;height:56px;margin:0 auto 14px;border-radius:16px;background:rgba(255,69,58,0.14);border:1px solid rgba(255,69,58,0.4);display:flex;align-items:center;justify-content:center;box-shadow:0 0 20px rgba(255,69,58,0.22);">
            <i class="fa-solid fa-shield-halved" style="font-size:26px;color:#ff453a;"></i>
        </div>
        <h3 class="confirm-title" style="color:#fff;font-size:18px;margin:0 0 8px;font-weight:900;letter-spacing:-0.2px;">Доступ ограничен</h3>
        <div class="confirm-subtitle" style="margin-bottom:14px;font-size:12px;color:#d4d4d8;line-height:1.45;">${message}</div>
        <div style="text-align:left;margin-bottom:14px;background:rgba(255,255,255,0.04);padding:12px;border-radius:12px;border:1px solid rgba(255,255,255,0.08);">
            <label style="font-size:11px;color:#a1a1aa;font-weight:600;margin-bottom:8px;display:block;">Обновите Trade-ссылку для разблокировки:</label>
            <input type="url" id="security-trade-input" placeholder="https://steamcommunity.com/tradeoffer/new/..." autocomplete="off" spellcheck="false" style="width:100%;background:rgba(0,0,0,0.5);border:1px solid rgba(255,255,255,0.14);color:#fff;padding:11px 10px;border-radius:10px;font-size:11px;font-family:monospace;outline:none;box-sizing:border-box;">
            <div style="display:flex;justify-content:center;margin-top:9px;">
                <button type="button" id="security-find-link-btn" style="background:rgba(102,192,244,0.1);border:1px solid rgba(102,192,244,0.3);color:#66c0f4;font-size:10px;font-weight:700;border-radius:7px;padding:5px 11px;cursor:pointer;display:inline-flex;align-items:center;gap:5px;"><i class="fa-solid fa-arrow-up-right-from-square"></i> Где найти?</button>
            </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;">
            <button id="security-save-btn" style="width:100%;padding:13px 16px;font-size:13px;background:linear-gradient(135deg,#ffe047 0%,#ffaa00 100%);color:#000;border:1px solid rgba(254,240,138,0.55);border-radius:12px;font-weight:800;cursor:pointer;box-shadow:0 6px 20px rgba(255,170,0,0.25);">Сохранить и продолжить</button>
            <button id="security-support-btn" style="width:100%;background:rgba(255,255,255,0.06);color:#a1a1aa;border:1px solid rgba(255,255,255,0.08);border-radius:12px;padding:11px;font-size:12px;font-weight:600;cursor:pointer;">Написать в поддержку</button>
        </div>
    </div>`;
    document.body.appendChild(overlay);
    requestAnimationFrame(() => { overlay.style.opacity = '1'; });
    window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('error');

    const saveBtn = overlay.querySelector('#security-save-btn');
    const input = overlay.querySelector('#security-trade-input');
    input.addEventListener('input', (e) => {
        let val = e.target.value.trim();
        if (val.includes('https://') && !val.startsWith('https://')) { val = val.slice(val.indexOf('https://')); input.value = val; }
        input.style.borderColor = (val.length > 20 && (!val.startsWith('https://steamcommunity.com') || !val.includes('partner=') || !val.includes('token='))) ? '#ff453a' : 'rgba(255,255,255,0.14)';
    });

    const flashErr = (txt) => {
        saveBtn.disabled = false; saveBtn.innerText = txt; saveBtn.style.background = '#ff453a'; saveBtn.style.color = '#fff';
        setTimeout(() => { saveBtn.innerText = 'Сохранить и продолжить'; saveBtn.style.background = 'linear-gradient(135deg,#ffe047 0%,#ffaa00 100%)'; saveBtn.style.color = '#000'; }, 2000);
    };

    overlay.querySelector('#security-find-link-btn').onclick = () => {
        const url = 'https://steamcommunity.com/id/me/tradeoffers/privacy#trade_offer_access_url';
        if (window.Telegram?.WebApp?.openLink) Telegram.WebApp.openLink(url);
        else window.open(url, '_blank');
    };

    saveBtn.onclick = async () => {
        const v = input.value.trim();
        if (!v.startsWith('https://steamcommunity.com/tradeoffer/new') || !v.includes('partner=') || !v.includes('token=')) {
            input.style.borderColor = '#ff453a';
            return flashErr('Неверный формат ссылки!');
        }
        saveBtn.disabled = true;
        saveBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Сохранение...';
        try {
            const resp = await fetch('/api/v1/user/trade_link/save', {
                method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ trade_link: v, ...getAuthPayload() })
            });
            if (!resp.ok) throw new Error('Save failed');
            saveBtn.innerHTML = '<i class="fa-solid fa-check"></i> Сохранено!';
            saveBtn.style.background = '#34c759'; saveBtn.style.color = '#fff';
            AppCache.clearData();
            setTimeout(() => window.location.reload(), 900);
        } catch {
            flashErr('Ошибка сохранения');
        }
    };

    overlay.querySelector('#security-support-btn').onclick = () => {
        if (window.Telegram?.WebApp?.openTelegramLink) Telegram.WebApp.openTelegramLink('https://t.me/hatelove_twitch');
        else window.location.href = 'https://t.me/hatelove_twitch';
    };

    if (userData?.is_admin) {
        overlay.onclick = (e) => {
            if (e.target === overlay) {
                overlay.style.opacity = '0';
                setTimeout(() => { overlay.remove(); unlockAppScroll(); }, 220);
            }
        };
    }
};

window.hasShownActivityWall = false;
window.showActivityWallModal = function(currentMsgs, requiredMsgs) {
    if (window.hasShownActivityWall || document.getElementById('activity-wall-modal')) return;
    window.hasShownActivityWall = true;
    lockAppScroll();

    const facts = [
        "Факт: Шанс выбить нож выше, чем шанс увидеть твое сообщение в чате.",
        "Факт: Ниндзя позавидует твоей способности сидеть в тени стрима.",
        "Факт: HATElavka работает на энергии чата, а не на солнечных батареях.",
        "Факт: Если ты сейчас моргнешь — напиши об этом в чат, это уже актив!",
        "Факт: 50 сообщений пишутся быстрее, чем грузится катка в CS2.",
        "Факт: Пока ты молчишь, где-то грустит один невыбитый тайного качества скин.",
        "Факт: Самый дорогой лут падает тем, кто хотя бы здоровается в чате.",
        "Факт: В HATElavka нет скрытых комиссий, но есть налог на молчание.",
        "Факт: Стример питается твоими сообщениями. Не дай ему уйти в AFK!",
        "Факт: Твой актив в чате работает лучше, чем танец с бубном перед открытием кейса.",
        "Факт: Ученые выяснили, что луркеры на Твиче со временем эволюционируют в камни.",
        "Факт: Твоя клавиатура скоро покроется паутиной. Спасай ее — напиши в чат!",
        "Факт: Смайлики придумали специально для тех, кому лень писать слова. Пользуйся.",
        "Факт: По статистике, 90% зрителей придумывают идеальную шутку, но так и не отправляют её.",
        "Факт: Если бы за молчание на стриме давали сабки, ты бы уже был шейхом Твича.",
        "Факт: Твой ник в списке зрителей выглядит одиноко. Познакомь его с чатом.",
        "Факт: Чат летит так медленно, что можно успеть прочитать «Войну и мир». Исправляй.",
        "Факт: Стример не умеет читать мысли на расстоянии. Придется использовать клавиатуру.",
        "Факт: Если ты напишешь в чат, твой комп не взорвется. Мы проверяли.",
        "Факт: Быть луркером — это искусство. Но сегодня HATElavka спонсирует только ремесленников.",
        "Факт: Алгоритмы Твича начинают думать, что ты бот. Докажи обратное!",
        "Факт: Twitch Prime не освобождает от налога на актив в HATElavka.",
        "Факт: Легенда гласит, что за 10 000 сообщений можно получить модерку. (Спойлер: нет).",
        "Факт: Каждый раз, когда ты молчишь на стриме, где-то грустит один Каппа.",
        "Факт: Писать в чат полезно для мелкой моторики пальцев, особенно перед клатчем 1 в 3.",
        "Факт: Халява любит смелых. А смелые не стесняются писать в чат!",
        "Факт: Зрители делятся на два типа: те, кто делает контент в чате, и те, кто ждет халяву. Угадай, кто ты?",
        "Факт: В чате нет режима «инкогнито». Мы знаем, что ты здесь, луркер.",
        "Факт: Если написать «GG» в чат, твоя карма улучшится на 1%, а шанс дропа — на 0%. Но это не точно."
    ];
    const randomFact = facts[Math.floor(Math.random() * facts.length)];
    const percent = Math.min((currentMsgs / Math.max(1, requiredMsgs)) * 100, 100).toFixed(1);

    const overlay = document.createElement('div');
    overlay.id = 'activity-wall-modal';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(4,4,7,0.88);z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);opacity:0;transition:opacity 0.25s ease;';
    overlay.innerHTML = `<div class="custom-confirm-box" style="padding:24px 20px 20px;width:100%;max-width:340px;background:linear-gradient(180deg,#1f1f24 0%,#151518 100%);border-radius:20px;border:1px solid rgba(251,191,36,0.35);text-align:center;box-shadow:0 16px 48px rgba(0,0,0,0.85),0 0 24px rgba(251,191,36,0.12);font-family:-apple-system,BlinkMacSystemFont,'SF Pro Display','Segoe UI',Roboto,sans-serif;">
        <div style="width:56px;height:56px;margin:0 auto 14px;border-radius:16px;background:rgba(251,191,36,0.14);border:1px solid rgba(251,191,36,0.4);display:flex;align-items:center;justify-content:center;box-shadow:0 0 20px rgba(251,191,36,0.22);">
            <i class="fa-solid fa-lock" style="font-size:26px;color:#fbbf24;"></i>
        </div>
        <h3 style="color:#fff;font-size:18px;margin:0 0 8px;font-weight:900;letter-spacing:-0.2px;">Проекту нужен твой актив!</h3>
        <div style="font-size:12px;color:#d4d4d8;line-height:1.45;text-align:left;margin-bottom:14px;">Бюджет HATElavka не бесконечен. Сейчас покупки и выводы открыты <b style="color:#fff;">только для активного комьюнити</b>.<br><br>Чтобы разблокировать кейсы, прояви себя на стримах или в чате! Залетай и общайся.</div>
        <div style="background:rgba(255,255,255,0.04);padding:12px;border-radius:12px;border:1px solid rgba(255,255,255,0.08);margin-bottom:12px;">
            <div style="display:flex;justify-content:space-between;font-size:11.5px;font-weight:800;color:#fff;margin-bottom:8px;"><span style="color:#a1a1aa;">Мой актив за месяц</span><span style="color:#fbbf24;">${currentMsgs} / ${requiredMsgs}</span></div>
            <div style="width:100%;height:7px;border-radius:999px;background:rgba(0,0,0,0.55);overflow:hidden;"><div style="height:100%;width:${percent}%;background:linear-gradient(90deg,#ff453a,#fbbf24);border-radius:999px;"></div></div>
        </div>
        <div style="font-size:11px;color:#e4e4e7;text-align:left;margin-bottom:16px;background:rgba(255,255,255,0.04);padding:10px 12px;border-radius:10px;border:1px solid rgba(255,255,255,0.08);line-height:1.4;"><span style="color:#fbbf24;font-weight:800;">💡</span> ${randomFact}</div>
        <div style="display:flex;flex-direction:column;gap:8px;">
            <div style="display:flex;gap:8px;width:100%;">
                <button onclick="window.Telegram?.WebApp?.openLink?Telegram.WebApp.openLink('https://twitch.tv/hatelove_ttv'):window.open('https://twitch.tv/hatelove_ttv','_blank')" style="flex:1;padding:13px 10px;background:linear-gradient(135deg,#9146ff 0%,#6d28d9 100%);color:#fff;border:1px solid rgba(196,181,253,0.4);border-radius:12px;font-weight:800;font-size:12.5px;cursor:pointer;display:flex;justify-content:center;align-items:center;gap:6px;"><i class="fa-brands fa-twitch"></i> Twitch</button>
                <button onclick="window.Telegram?.WebApp?.openTelegramLink?Telegram.WebApp.openTelegramLink('https://t.me/hatelovettv'):window.open('https://t.me/hatelovettv','_blank')" style="flex:1;padding:13px 10px;background:linear-gradient(135deg,#2AABEE 0%,#1d8ed1 100%);color:#fff;border:1px solid rgba(125,211,252,0.4);border-radius:12px;font-weight:800;font-size:12.5px;cursor:pointer;display:flex;justify-content:center;align-items:center;gap:6px;"><i class="fa-brands fa-telegram"></i> Telegram</button>
            </div>
            <button id="close-activity-wall-btn" style="width:100%;padding:11px;background:rgba(255,255,255,0.06);color:#a1a1aa;border:1px solid rgba(255,255,255,0.08);border-radius:12px;font-size:12px;font-weight:600;cursor:pointer;">Понятно</button>
        </div>
    </div>`;
    document.body.appendChild(overlay);
    requestAnimationFrame(() => { overlay.style.opacity = '1'; });
    window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('warning');

    const closeModal = () => {
        overlay.style.opacity = '0';
        setTimeout(() => { overlay.remove(); unlockAppScroll(); window.hasShownActivityWall = false; }, 220);
    };
    overlay.querySelector('#close-activity-wall-btn').onclick = (e) => {
        e.preventDefault(); e.stopPropagation();
        closeModal();
    };
    overlay.onclick = (e) => { if (e.target === overlay) closeModal(); };
};

// ================================================================
// 11. РЕФЕРАЛКА, ПОДАРКИ И ТУТОРИАЛ
// ================================================================
async function checkReferralAndWelcome(uData) {
    const rawParam = window.Telegram?.WebApp?.initDataUnsafe?.start_param || null;
    const bonusBtn = document.getElementById('open-bonus-btn');
    let validRefCode = null;
    if (rawParam?.startsWith('r_')) {
        validRefCode = rawParam;
        AppCache.setRaw('cached_referral_code', validRefCode, 'local');
    }
    if (uData.referral_activated_at) {
        bonusBtn?.classList.add('hidden');
        ['openRefPopupOnLoad', 'cached_referral_code', 'pending_ref_code'].forEach(k => AppCache.remove(k));
        return;
    }
    const codeToPass = validRefCode || AppCache.getRaw('cached_referral_code');
    if (uData.referrer_id || codeToPass) {
        if (bonusBtn) { bonusBtn.classList.remove('hidden'); bonusBtn.onclick = () => openWelcomePopup(uData, codeToPass); }
        if (AppCache.getRaw('openRefPopupOnLoad')) {
            openWelcomePopup(uData, AppCache.getRaw('pending_ref_code') || codeToPass);
            AppCache.remove('openRefPopupOnLoad');
        } else if (!AppCache.getRaw('bonusPopupDeferred')) {
            openWelcomePopup(uData, codeToPass);
        }
    } else {
        bonusBtn?.classList.add('hidden');
    }
}

function markStepDone(stepEl, iconEl) {
    if (stepEl) { stepEl.style.border = '1px solid rgba(52,199,89,0.4)'; stepEl.style.background = 'rgba(52,199,89,0.1)'; }
    if (iconEl) { iconEl.className = 'fa-solid fa-circle-check'; iconEl.style.color = '#34c759'; }
}
function markStepError(stepEl, iconEl) {
    if (stepEl) { stepEl.style.border = '1px solid rgba(255,59,48,0.4)'; stepEl.style.background = 'rgba(255,59,48,0.1)'; }
    if (iconEl) { iconEl.className = 'fa-solid fa-circle-xmark'; iconEl.style.color = '#ff3b30'; }
}
function markStepPending(stepEl, iconEl) {
    if (stepEl) { stepEl.style.border = '1px solid rgba(255,215,0,0.4)'; stepEl.style.background = 'rgba(255,215,0,0.1)'; }
    if (iconEl) { iconEl.className = 'fa-solid fa-spinner fa-spin'; iconEl.style.color = '#ffd700'; }
}

async function openWelcomePopup(currentUserData, referralCode = null) {
    try {
        const popup = document.getElementById('welcome-popup');
        if (!popup) return;
        popup.style.zIndex = '999999';
        popup.style.pointerEvents = 'auto';

        const laterBtn = document.getElementById('later-btn');
        const actionBtn = document.getElementById('action-btn');
        const stepTwitch = document.getElementById('step-twitch');
        const stepTg = document.getElementById('step-tg');
        let localUser = currentUserData || {};

        popup.classList.remove('hidden');
        popup.classList.add('visible');
        if (actionBtn) { actionBtn.disabled = false; actionBtn.textContent = 'Проверка...'; actionBtn.style.background = ''; }

        if (laterBtn) {
            laterBtn.onclick = (e) => {
                e.preventDefault();
                popup.classList.remove('visible');
                setTimeout(() => popup.classList.add('hidden'), 300);
                AppCache.setRaw('bonusPopupDeferred', 'true', 'local');
                AppCache.remove('openRefPopupOnLoad');
                document.getElementById('open-bonus-btn')?.classList.remove('hidden');
            };
        }

        function renderTwitchSection() {
            if (!stepTwitch) return;
            if (!localUser.twitch_id) {
                stepTwitch.innerHTML = `<div style="display:flex;align-items:center;justify-content:space-between;width:100%;margin-bottom:12px;"><div style="display:flex;align-items:center;gap:10px;"><i class="fa-brands fa-twitch" style="font-size:20px;color:#9146ff;width:24px;text-align:center;"></i><div style="text-align:left;"><div style="font-weight:500;font-size:14px;color:#fff;">Привязка Twitch</div><div style="font-size:11px;color:#aaa;">Обязательно для бонуса</div></div></div><i id="icon-twitch" class="fa-regular fa-circle" style="color:#aaa;font-size:16px;"></i></div><div style="display:flex;gap:8px;width:100%;"><button id="twitch-help-btn-popup" style="background:rgba(145,70,255,0.2);color:#9146ff;border:1px solid rgba(145,70,255,0.4);border-radius:8px;width:42px;height:36px;display:flex;align-items:center;justify-content:center;cursor:pointer;flex-shrink:0;"><i class="fa-solid fa-question" style="font-size:16px;"></i></button><button id="connect-twitch-btn-popup" style="background:#9146ff;color:#fff;border:none;border-radius:8px;height:36px;flex-grow:1;font-weight:600;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;font-size:13px;"><i class="fa-brands fa-twitch"></i> Привязать</button></div>`;
                stepTwitch.onclick = null; stepTwitch.style.cursor = 'default'; stepTwitch.style.display = 'block'; stepTwitch.style.padding = '12px';

                const btnConnect = document.getElementById('connect-twitch-btn-popup');
                if (btnConnect) {
                    btnConnect.onclick = async (e) => {
                        e.preventDefault(); e.stopPropagation();
                        const orig = btnConnect.innerHTML;
                        const refToSave = referralCode || AppCache.getRaw('cached_referral_code');
                        if (refToSave) AppCache.setRaw('pending_ref_code', refToSave, 'local');
                        btnConnect.style.opacity = '0.7';
                        btnConnect.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';
                        try {
                            const initData = getAuthPayload().initData;
                            if (!initData) throw new Error('Нет данных авторизации');
                            AppCache.setRaw('auth_source', 'menu', 'local');
                            const resp = await fetch(`/api/v1/auth/twitch_oauth?initData=${encodeURIComponent(initData)}&redirect=/`, { cache: 'no-store' });
                            if (!resp.ok) throw new Error(`Ошибка сервера: ${resp.status}`);
                            const data = await resp.json();
                            if (data.url) {
                                AppCache.setRaw('openRefPopupOnLoad', 'true', 'local');
                                window.Telegram?.WebApp?.openLink ? Telegram.WebApp.openLink(data.url) : window.open(data.url, '_blank');
                                window.Telegram?.WebApp?.close?.();
                            }
                        } catch (err) {
                            customAlert('Ошибка: ' + err.message);
                            btnConnect.style.opacity = '1'; btnConnect.innerHTML = orig;
                        }
                    };
                }
                document.getElementById('twitch-help-btn-popup')?.addEventListener('click', (e) => {
                    e.stopPropagation();
                    popup.classList.remove('visible');
                    document.getElementById('sos-modal-overlay')?.classList.remove('hidden');
                });
            } else {
                stepTwitch.innerHTML = `<div style="display:flex;align-items:center;justify-content:space-between;width:100%;"><div style="display:flex;align-items:center;gap:10px;"><i class="fa-brands fa-twitch" style="font-size:20px;color:#9146ff;width:24px;text-align:center;"></i><div style="text-align:left;"><div style="font-weight:500;font-size:14px;color:#fff;">Twitch привязан</div><div style="font-size:11px;color:#aaa;">Аккаунт подключен</div></div></div><i id="icon-twitch" class="fa-solid fa-circle-check" style="color:#34c759;font-size:16px;"></i></div>`;
                stepTwitch.style.cursor = 'pointer'; stepTwitch.style.display = 'flex'; stepTwitch.style.padding = '16px';
                stepTwitch.onclick = () => window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('success');
                markStepDone(stepTwitch, document.getElementById('icon-twitch'));
            }
        }

        renderTwitchSection();
        if (stepTg) stepTg.onclick = () => window.Telegram?.WebApp?.openTelegramLink ? Telegram.WebApp.openTelegramLink('https://t.me/hatelove_ttv') : window.open('https://t.me/hatelove_ttv', '_blank');
        const sosClose = document.getElementById('sos-close-btn');
        if (sosClose) sosClose.onclick = () => { document.getElementById('sos-modal-overlay')?.classList.add('hidden'); popup.classList.add('visible'); };
        const sosAdmin = document.getElementById('sos-admin-btn');
        if (sosAdmin) sosAdmin.onclick = () => window.Telegram?.WebApp?.openTelegramLink ? Telegram.WebApp.openTelegramLink('https://t.me/hatelove_twitch') : window.open('https://t.me/hatelove_twitch', '_blank');

        async function runCheck(isManual = false) {
            if (!popup.classList.contains('visible') || !actionBtn) return;
            if (actionBtn.textContent.includes('ЗАБРАТЬ') && !isManual) return;
            actionBtn.disabled = true; actionBtn.textContent = 'Проверка...'; actionBtn.style.background = '#3a3a3c';
            const curIconTg = document.getElementById('icon-tg');
            const curIconTw = document.getElementById('icon-twitch');
            if (curIconTg && !curIconTg.classList.contains('fa-circle-check')) curIconTg.className = 'fa-solid fa-spinner fa-spin';
            if (curIconTw && !curIconTw.classList.contains('fa-circle-check')) curIconTw.className = 'fa-solid fa-spinner fa-spin';

            let tgOk = false, checkFailed = false;
            try {
                const tgRes = await makeApiRequest('/api/v1/user/check_subscription', {}, 'POST', true);
                if (tgRes?.is_subscribed) tgOk = true;
            } catch { checkFailed = true; }

            try {
                const fresh = await makeApiRequest('/api/v1/bootstrap', {}, 'POST', true);
                if (fresh?.user) { localUser = fresh.user; userData = fresh.user; renderTwitchSection(); }
            } catch {}

            if (!popup.classList.contains('visible')) return;
            const twitchOk = Boolean(localUser.twitch_id);
            if (!checkFailed) (tgOk ? markStepDone : markStepError)(stepTg, document.getElementById('icon-tg'));
            else markStepPending(stepTg, document.getElementById('icon-tg'));
            (twitchOk ? markStepDone : markStepError)(stepTwitch, document.getElementById('icon-twitch'));

            if (tgOk && twitchOk) {
                window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('success');
                actionBtn.disabled = false; actionBtn.innerHTML = 'ЗАБРАТЬ БОНУС 🎁';
                Object.assign(actionBtn.style, { background: '#FFD700', color: '#000', fontWeight: '800' });
                actionBtn.onclick = async () => {
                    actionBtn.disabled = true; actionBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Забираем...';
                    const finalRef = referralCode || AppCache.getRaw('pending_ref_code') || AppCache.getRaw('cached_referral_code');
                    try {
                        const res = await makeApiRequest('/api/v1/user/referral/activate', { referral_code: finalRef }, 'POST', true);
                        if (res) {
                            window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('success');
                            actionBtn.textContent = 'Готово!';
                            document.getElementById('open-bonus-btn')?.classList.add('hidden');
                            ['openRefPopupOnLoad', 'bonusPopupDeferred', 'pending_ref_code', 'cached_referral_code'].forEach(k => AppCache.remove(k));
                            setTimeout(() => {
                                popup.classList.remove('visible'); popup.classList.add('hidden');
                                const sm = document.getElementById('subscription-success-modal');
                                if (sm) { sm.classList.remove('hidden'); sm.classList.add('visible'); }
                                refreshDataSilently(true);
                            }, 500);
                        }
                    } catch (e) {
                        customAlert(e.message || 'Ошибка сети');
                        actionBtn.disabled = false; actionBtn.textContent = 'ЗАБРАТЬ БОНУС 🎁';
                    }
                };
            } else {
                if (!checkFailed) window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('error');
                actionBtn.disabled = false; actionBtn.textContent = 'Проверить снова';
                actionBtn.onclick = () => runCheck(true);
            }
        }
        setTimeout(() => runCheck(false), 400);
    } catch (err) {
        console.error('[BONUS] Ошибка:', err);
    }
}

async function checkGift() {
    if (!bonusGiftEnabled) { dom.giftContainer?.classList.add('hidden'); return; }
    try {
        const res = await makeApiRequest('/api/v1/gift/check', {}, 'POST', true);
        dom.giftContainer?.classList.toggle('hidden', !res?.available);
    } catch {}
}

function renderGiftResult(result) {
    dom.giftContentInitial?.classList.add('hidden');
    dom.giftContentResult?.classList.remove('hidden');
    const giftBtn = document.getElementById('daily-gift-btn');
    if (giftBtn) giftBtn.style.display = 'none';
    dom.giftContainer?.classList.add('hidden');
    dom.giftPromoBlock?.classList.add('hidden');

    if (result.type === 'tickets') {
        dom.giftResultIcon.innerHTML = '🎟️';
        dom.giftResultText.innerHTML = `Вы получили <b>${result.value}</b>&nbsp;${declOfNum(result.value, ['билет', 'билета', 'билетов'])}!`;
    } else if (result.type === 'coins') {
        dom.giftResultIcon.innerHTML = '💰';
        dom.giftResultText.innerHTML = `Вы получили <b>${result.value}</b>&nbsp;${declOfNum(result.value, ['монету', 'монеты', 'монет'])}!`;
    } else if (result.type === 'skin') {
        dom.giftResultIcon.innerHTML = `<img src="${escapeHTML(result.meta?.image_url || '')}" style="width:100px;height:100px;object-fit:contain;">`;
        dom.giftResultText.innerHTML = `<b>${escapeHTML(result.meta?.name || 'Скин')}</b>`;
    }

    if (result.subscription_required) {
        if (giftBtn) giftBtn.style.display = 'flex';
        dom.giftResultTitle.textContent = 'ПОЧТИ ТВОЁ!'; dom.giftResultTitle.style.color = '#ff3b30';
        dom.giftCloseBtn.textContent = 'Подписаться и забрать'; dom.giftCloseBtn.style.background = '#0088cc';
        dom.giftCloseBtn.onclick = (e) => {
            e.preventDefault();
            window.Telegram?.WebApp?.openTelegramLink ? Telegram.WebApp.openTelegramLink('https://t.me/hatelove_ttv') : window.open('https://t.me/hatelove_ttv', '_blank');
            dom.giftModalOverlay?.classList.add('hidden');
            unlockAppScroll();
        };
    } else {
        dom.giftResultTitle.textContent = 'Поздравляем!'; dom.giftResultTitle.style.color = '#34c759';
        dom.giftCloseBtn.textContent = 'Круто!'; dom.giftCloseBtn.style.background = '#555';
        dom.giftCloseBtn.onclick = () => { dom.giftModalOverlay?.classList.add('hidden'); unlockAppScroll(); };
    }
}

function syncPremiumGiftButton(giftAvailable) {
    const isEnabled = bonusGiftEnabled === true || String(bonusGiftEnabled).toLowerCase() === 'true';
    const existing = document.getElementById('daily-gift-btn-premium');

    if (!giftAvailable || !isEnabled) {
        if (existing) { existing.style.right = '-100px'; setTimeout(() => existing.remove(), 600); }
        return;
    }
    if (existing) return;

    const btnWrap = document.createElement('div');
    btnWrap.id = 'daily-gift-btn-premium';
    btnWrap.style.cssText = 'position:fixed;right:-100px;bottom:calc(env(safe-area-inset-bottom,20px) + 85px);z-index:1000;transition:right 0.6s cubic-bezier(0.175,0.885,0.32,1.275);';
    btnWrap.innerHTML = `<button style="width:56px;height:56px;border-radius:50%;background:linear-gradient(135deg,#FFD700 0%,#ffaa00 100%);border:3px solid rgba(255,255,255,0.3);box-shadow:0 4px 15px rgba(255,215,0,0.5),inset 0 -4px 10px rgba(0,0,0,0.2);display:flex;align-items:center;justify-content:center;cursor:pointer;animation:floatGift 3s ease-in-out infinite;outline:none;"><i class="fa-solid fa-gift" style="font-size:24px;color:#000;"></i></button>`;
    document.body.appendChild(btnWrap);
    requestAnimationFrame(() => setTimeout(() => { btnWrap.style.right = '20px'; }, 500));

    btnWrap.onclick = () => {
        if (document.getElementById('premium-gift-modal')) return;
        const overlay = document.createElement('div');
        overlay.id = 'premium-gift-modal';
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.85);z-index:999999999;display:flex;align-items:center;justify-content:center;backdrop-filter:blur(25px);-webkit-backdrop-filter:blur(25px);opacity:0;transition:opacity 0.3s ease;';
        overlay.innerHTML = `<style>@keyframes giftPulse{0%,100%{transform:scale(1);filter:drop-shadow(0 0 15px rgba(255,215,0,0.4))}50%{transform:scale(1.05);filter:drop-shadow(0 0 30px rgba(255,215,0,0.8))}}@keyframes popIn{0%{transform:scale(0.9);opacity:0}100%{transform:scale(1);opacity:1}}@keyframes floatGift{0%,100%{transform:translateY(0) scale(1)}50%{transform:translateY(-10px) scale(1.05)}}@keyframes shakeGift{0%,100%{transform:rotate(0)}25%,75%{transform:rotate(-10deg) scale(1.1)}50%{transform:rotate(10deg) scale(1.1)}}</style>
            <div style="width:100%;max-width:320px;text-align:center;animation:popIn 0.3s cubic-bezier(0.175,0.885,0.32,1.275);position:relative;padding:20px;">
                <button id="pg-close-x" style="position:absolute;top:-30px;right:10px;background:transparent;border:none;color:rgba(255,255,255,0.4);font-size:24px;cursor:pointer;"><i class="fa-solid fa-xmark"></i></button>
                <h3 style="color:#fff;font-size:22px;margin-bottom:10px;font-weight:900;text-transform:uppercase;">Ежедневный бонус</h3>
                <div id="pg-desc" style="font-size:14px;color:#ccc;margin-bottom:30px;line-height:1.4;">Забирай монетки или билеты каждый день!</div>
                <div style="height:120px;display:flex;align-items:center;justify-content:center;margin-bottom:40px;"><i id="pg-icon" class="fa-solid fa-gift" style="font-size:90px;color:#FFD700;animation:giftPulse 2s infinite;"></i></div>
                <button id="pg-open-btn" style="width:100%;padding:18px;background:linear-gradient(135deg,#ffd700 0%,#ffaa00 100%);color:#000;border:none;border-radius:16px;font-weight:900;font-size:16px;text-transform:uppercase;cursor:pointer;box-shadow:0 8px 25px rgba(255,204,0,0.4);"><i class="fa-solid fa-unlock" style="margin-right:6px;"></i> ОТКРЫТЬ</button>
            </div>`;
        document.body.appendChild(overlay);
        requestAnimationFrame(() => { overlay.style.opacity = '1'; });
        const closeOverlay = () => { overlay.style.opacity = '0'; setTimeout(() => overlay.remove(), 300); };
        overlay.querySelector('#pg-close-x').onclick = closeOverlay;

        overlay.querySelector('#pg-open-btn').onclick = async function() {
            this.style.opacity = '0'; this.style.pointerEvents = 'none';
            const haptic = window.Telegram?.WebApp?.HapticFeedback;
            const descEl = overlay.querySelector('#pg-desc');
            const iconEl = overlay.querySelector('#pg-icon');
            const steps = ['Развязываем ленточку...', 'Открываем коробку...', 'Заглядываем внутрь...'];
            let step = 0;
            haptic?.impactOccurred?.('medium');
            iconEl.style.animation = 'shakeGift 0.6s infinite';
            const animInt = setInterval(() => {
                if (step < steps.length) {
                    descEl.innerHTML = `<span style="color:#FFD700;font-weight:800;font-size:16px;">${steps[step++]}</span>`;
                    haptic?.impactOccurred?.('light');
                }
            }, 600);
            try {
                const [res] = await Promise.all([makeApiRequest('/api/v1/gift/claim', {}, 'POST'), new Promise(r => setTimeout(r, 2200))]);
                clearInterval(animInt);
                haptic?.impactOccurred?.('heavy');
                const card = overlay.querySelector('div');
                card.style.opacity = '0'; card.style.transform = 'scale(0.9)'; card.style.transition = 'all 0.3s ease';
                setTimeout(() => {
                    const isT = res.type === 'tickets';
                    const iconHtml = isT
                        ? '<i class="fa-solid fa-ticket" style="font-size:90px;color:#2AABEE;filter:drop-shadow(0 0 35px rgba(42,171,238,0.8));animation:floatGift 3s ease-in-out infinite;"></i>'
                        : '<i class="fa-solid fa-coins" style="font-size:90px;color:#FFD700;filter:drop-shadow(0 0 35px rgba(255,215,0,0.8));animation:floatGift 3s ease-in-out infinite;"></i>';
                    const textHtml = isT
                        ? `Вы получили <b style="color:#2AABEE;font-size:20px;">${res.value}</b> ${declOfNum(res.value, ['билет', 'билета', 'билетов'])}`
                        : `Вы получили <b style="color:#FFD700;font-size:20px;">${res.value}</b> ${declOfNum(res.value, ['монетку', 'монетки', 'монеток'])}`;
                    const titleHtml = res.subscription_required
                        ? '<div style="color:#ff3b30;font-weight:900;font-size:26px;text-transform:uppercase;">ПОЧТИ ТВОЁ!</div>'
                        : '<div style="color:#34c759;font-weight:900;font-size:26px;text-transform:uppercase;">ПОЗДРАВЛЯЕМ!</div>';
                    const btnHtml = res.subscription_required
                        ? '<button id="pg-close-final" style="width:100%;padding:18px;background:linear-gradient(135deg,#2AABEE,#229ED9);color:#fff;border:none;border-radius:16px;font-weight:900;font-size:15px;text-transform:uppercase;cursor:pointer;"><i class="fa-brands fa-telegram" style="margin-right:6px;"></i> Подписаться</button>'
                        : '<button id="pg-close-final" style="width:100%;padding:18px;background:rgba(255,255,255,0.15);color:#fff;border:1px solid rgba(255,255,255,0.2);border-radius:16px;font-weight:900;font-size:15px;text-transform:uppercase;cursor:pointer;">Круто, спасибо!</button>';
                    if (!res.subscription_required) {
                        haptic?.notificationOccurred?.('success');
                        btnWrap.style.right = '-100px';
                        setTimeout(() => btnWrap.remove(), 600);
                    }
                    card.innerHTML = `<div style="margin:10px 0 30px;">${titleHtml}</div><div style="height:120px;display:flex;align-items:center;justify-content:center;margin-bottom:30px;">${iconHtml}</div><div style="font-size:16px;color:#fff;margin-bottom:40px;font-weight:600;">${textHtml}</div>${btnHtml}`;
                    card.style.opacity = '1'; card.style.transform = 'scale(1)';
                    card.querySelector('#pg-close-final').onclick = (e) => {
                        if (res.subscription_required) {
                            e.preventDefault();
                            window.Telegram?.WebApp?.openTelegramLink ? Telegram.WebApp.openTelegramLink('https://t.me/hatelove_ttv') : window.open('https://t.me/hatelove_ttv', '_blank');
                        }
                        closeOverlay();
                    };
                }, 300);
                if (typeof checkBalance === 'function') checkBalance(true);
            } catch {
                clearInterval(animInt);
                closeOverlay();
            }
        };
    };
}

document.getElementById('daily-gift-btn')?.addEventListener('click', () => {
    dom.giftModalOverlay?.classList.remove('hidden');
    dom.giftContentInitial?.classList.remove('hidden');
    dom.giftContentResult?.classList.add('hidden');
});
document.getElementById('gift-open-btn')?.addEventListener('click', async function() {
    const orig = this.innerHTML;
    this.disabled = true; this.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Открываем...';
    try {
        const res = await makeApiRequest('/api/v1/gift/claim', {}, 'POST');
        renderGiftResult(res);
        if (typeof checkBalance === 'function') checkBalance(true);
    } catch {
        dom.giftModalOverlay?.classList.add('hidden');
    } finally {
        this.disabled = false; this.innerHTML = orig;
    }
});
document.getElementById('gift-x-btn')?.addEventListener('click', () => dom.giftModalOverlay?.classList.add('hidden'));
document.getElementById('gift-close-btn')?.addEventListener('click', () => dom.giftModalOverlay?.classList.add('hidden'));

const tutorialSteps = [
    { element: '.top-header', title: 'Ваш Профиль и Баланс', text: 'Сверху находится ваш профиль и баланс монет/билетов.' },
    { element: '#main-slider-container', title: 'Актуальные События', text: 'В этом слайдере находятся различные мероприятия!' },
    { element: '#shortcut-quests', title: 'Задания', text: 'Выполняйте задания и получайте награды.' },
    { element: '.toggle-container', title: 'Магазин Скинов', text: 'Переключайтесь на вкладку КЕЙСЫ, чтобы обменивать звезды на скины!' }
];
let currentTutorialStep = 0;

function showTutorialStep(stepIndex) {
    document.querySelectorAll('.tutorial-highlight').forEach(el => el.classList.remove('tutorial-highlight'));
    if (stepIndex >= tutorialSteps.length) { dom.tutorialOverlay?.classList.add('hidden'); return; }
    const step = tutorialSteps[stepIndex];
    setTimeout(() => {
        const el = document.querySelector(step.element);
        if (el) {
            el.classList.add('tutorial-highlight');
            if (dom.tutorialTitle) dom.tutorialTitle.textContent = step.title;
            if (dom.tutorialText) dom.tutorialText.innerHTML = step.text;
            if (dom.tutorialStepCounter) dom.tutorialStepCounter.textContent = `Шаг ${stepIndex + 1} из ${tutorialSteps.length}`;
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
    }, 150);
}
function startTutorial() { currentTutorialStep = 0; dom.tutorialOverlay?.classList.remove('hidden'); showTutorialStep(0); }
if (dom.tutorialNextBtn) dom.tutorialNextBtn.onclick = () => showTutorialStep(++currentTutorialStep);
if (dom.tutorialSkipBtn) dom.tutorialSkipBtn.onclick = () => {
    dom.tutorialOverlay?.classList.add('hidden');
    document.querySelectorAll('.tutorial-highlight').forEach(el => el.classList.remove('tutorial-highlight'));
};

// ================================================================
// 12. ПРИВЕТСТВЕННЫЙ БОНУС (MATRIX / WELCOME) — ФИКС ГОНКИ ЧАТА
// ================================================================
window.claimMatrixReward = async function() {
    const btn = document.getElementById('matrix-claim-btn');
    if (!btn) return;
    btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';
    window.Telegram?.WebApp?.HapticFeedback?.impactOccurred?.('medium');
    try {
        await makeApiRequest('/api/v1/matrix/claim', {}, 'POST');
        window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('success');
        customAlert('Поздравляем! Кейс NUT-NUT и 10 🎟️ зачислены на твой аккаунт!');
        const c = document.getElementById('matrix-quest-tracker');
        if (c) c.style.display = 'none';
        if (typeof checkBalance === 'function') checkBalance(true);
    } catch {
        btn.disabled = false; btn.innerText = 'ЗАБРАТЬ ПРИЗ';
    }
};

async function submitMatrixChoice(pill) {
    try {
        await makeApiRequest('/api/v1/matrix/choose', { choice: pill }, 'POST');
        AppCache.setRaw('matrix_dismissed', 'true', 'session');
        const modal = document.getElementById('matrix-event-modal');
        if (modal) { modal.style.opacity = '0'; setTimeout(() => modal.remove(), 400); }
        if (pill === 'red') {
            AppCache.setRaw('force_open_shop', 'true', 'local');
            AppCache.clearData();
            customAlert('Ты выбрал путь ленивца. Траст снижен, кейс выдан.');
        } else {
            customAlert('Путь развития принят! Выполняй задания для награды.');
        }
        setTimeout(() => window.location.reload(), 1500);
    } catch {
        customAlert('Произошла ошибка при выборе пути.');
    }
}

function checkMatrixEvent(matrixData, welcomeConfig) {
    if (document.body.classList.contains('browser-mode') && !AppCache.getRaw('tg_web_auth_token')) return;

    const isAdmin = Boolean(userData?.is_admin);
    const existingModal = document.getElementById('matrix-event-modal');
    if (!welcomeConfig) { existingModal?.remove(); return; }

    const isAdminTest = isAdmin && welcomeConfig.admin_test_mode !== false;
    const pillStr = String(matrixData?.selected_pill || '');
    const alreadyClaimedNew = pillStr.startsWith('welcome_');

    if (isAdminTest) {
        if (AppCache.getRaw('welcome_skip_next_reload', 'session') === 'true') {
            AppCache.remove('welcome_skip_next_reload');
            window._welcomeClosedThisLoad = true;
            return;
        }
        if (window._welcomeClosedThisLoad) return;
    } else {
        const shouldHide = !welcomeConfig.enabled
            || AppCache.getRaw('matrix_dismissed', 'session')
            || alreadyClaimedNew
            || (!welcomeConfig.for_all && Boolean(pillStr));
        if (shouldHide) { existingModal?.remove(); return; }
    }
    if (existingModal) return;

    const tasks = welcomeConfig.tasks || [];
    const requiredTasks = tasks.filter(t => t.required);
    const extraTasks = tasks.filter(t => !t.required);
    const tiers = [...(welcomeConfig.tiers || [])].sort((a, b) => a.min_extra - b.min_extra);
    const btnClaimPrefix = welcomeConfig.btn_claim_prefix || 'Забрать';
    const EXTRA_MIN_WAIT_MS = 5000;

    let inChannel = false;
    let inChat = false;
    let pendingSubCheck = null;
    let returnDebounceTimer = null;
    let isFirstRender = true;
    let isExtraOpen = false;
    let lastRenderedCaseName = '';
    const visitedTasks = new Set();
    const visitedAt = new Map();
    const completedExtra = new Set();

    const getCurrentTier = () => {
        let cur = tiers[0] || { case_name: 'Стартовый кейс', label: 'Базовый кейс' };
        for (const t of tiers) if (completedExtra.size >= t.min_extra) cur = t;
        return cur;
    };

    const getNextTier = () => tiers.find(t => t.min_extra > completedExtra.size) || null;

    const getCaseImageUrl = (tier) => {
        if (tier?.image_url) return tier.image_url;
        const target = String(tier?.case_name || '').trim().toLowerCase();
        if (!target) return '';
        const sources = [...(itemsCache[2716312] || []), ...Object.values(AppCache.getShopAll()).flat()];
        const found = sources.find(it => String(it?.name || '').trim().toLowerCase() === target);
        return found ? (found.replaced_image_url || found.image_url || '') : '';
    };

    const openTaskUrl = (url) => {
        if (!url) return;
        if (url.includes('t.me/') && window.Telegram?.WebApp?.openTelegramLink) Telegram.WebApp.openTelegramLink(url);
        else if (window.Telegram?.WebApp?.openLink) Telegram.WebApp.openLink(url);
        else window.open(url, '_blank');
    };

    const showWelcomeNotice = (type, title, message, btnText = 'Понятно', onClose = null) => {
        document.getElementById('wl-notice-overlay')?.remove();
        const iconHtml = type === 'success'
            ? '<i class="fa-solid fa-circle-check" style="color:#34c759;filter:drop-shadow(0 0 10px rgba(52,199,89,0.5));"></i>'
            : '<i class="fa-solid fa-circle-exclamation" style="color:#ff453a;filter:drop-shadow(0 0 10px rgba(255,69,58,0.5));"></i>';
        const notice = document.createElement('div');
        notice.id = 'wl-notice-overlay';
        notice.style.cssText = 'position:fixed;inset:0;background:rgba(4,4,7,0.88);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:14px;box-sizing:border-box;animation:wlOverlayFade 0.16s ease-out forwards;';
        notice.innerHTML = `<div style="width:88%;max-width:285px;text-align:center;animation:wlModalPop 0.22s cubic-bezier(0.16,1,0.3,1) forwards;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Display','Segoe UI',Roboto,sans-serif;"><div style="font-size:28px;margin-bottom:8px;line-height:1;">${iconHtml}</div><div style="font-size:14.5px;font-weight:800;color:#fff;margin-bottom:5px;">${escapeHTML(title)}</div><div style="font-size:11px;color:#f4f4f5;line-height:1.45;margin-bottom:14px;">${message}</div><button id="wl-notice-ok" style="width:100%;padding:9.5px 14px;border-radius:10px;background:linear-gradient(135deg,rgba(139,92,246,0.58) 0%,rgba(109,40,217,0.42) 100%);border:1px solid rgba(216,180,254,0.58);color:#fff;font-size:10.5px;font-weight:700;cursor:pointer;">${escapeHTML(btnText)}</button></div>`;
        const closeNotice = () => { notice.style.opacity = '0'; notice.style.transition = 'opacity 0.15s ease'; setTimeout(() => { notice.remove(); onClose?.(); }, 150); };
        notice.querySelector('#wl-notice-ok').onclick = closeNotice;
        notice.onclick = (e) => { if (e.target === notice) closeNotice(); };
        document.body.appendChild(notice);
    };

    const overlay = document.createElement('div');
    overlay.id = 'matrix-event-modal';
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(4,4,7,0.88);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);z-index:2147483646;display:flex;align-items:center;justify-content:center;padding:calc(10px + env(safe-area-inset-top, 0px)) 12px calc(10px + env(safe-area-inset-bottom, 0px));box-sizing:border-box;animation:wlOverlayFade 0.16s ease-out forwards;';    overlay.innerHTML = `<style>
        @keyframes wlOverlayFade{0%{opacity:0}100%{opacity:1}}
        @keyframes wlModalPop{0%{opacity:0;transform:scale3d(0.92,0.92,1) translate3d(0,8px,0)}100%{opacity:1;transform:scale3d(1,1,1) translate3d(0,0,0)}}
        @keyframes wlCardPop{0%{opacity:0;transform:translateY(8px)}100%{opacity:1;transform:translateY(0)}}
        @keyframes wlCaseUpgrade{0%{transform:scale(0.8);opacity:0.3}60%{transform:scale(1.08);opacity:1}100%{transform:scale(1);opacity:1}}
        .wl-modal-box{width:92%;max-width:320px;text-align:center;display:flex;flex-direction:column;align-items:center;max-height:100%;overflow:hidden;animation:wlModalPop 0.22s cubic-bezier(0.16,1,0.3,1) forwards;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Display','Segoe UI',Roboto,sans-serif;}
        .wl-admin-pill{flex-shrink:0;display:inline-flex;align-items:center;padding:2.5px 9px;border-radius:999px;font-size:8.5px;font-weight:800;letter-spacing:0.6px;color:#fbbf24;background:rgba(251,191,36,0.1);border:1px solid rgba(251,191,36,0.38);margin-bottom:6px;text-transform:uppercase;}
        .wl-head{flex-shrink:0;font-size:14.5px;font-weight:900;letter-spacing:-0.2px;color:#fff;margin:0 0 6px;line-height:1.15;text-transform:uppercase;text-shadow:0 2px 8px rgba(0,0,0,0.9);}
        .wl-case-showcase{flex-shrink:0;display:flex;flex-direction:column;align-items:center;justify-content:center;margin-bottom:8px;}
        .wl-case-img-wrap{height:118px;display:flex;align-items:center;justify-content:center;margin-bottom:2px;}
        .wl-case-img{max-height:116px;max-width:190px;object-fit:contain;}
        .wl-case-img.pop{animation:wlCaseUpgrade 0.4s cubic-bezier(0.16,1,0.3,1);}
        .wl-case-name-pill{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;background:rgba(251,191,36,0.08);border:1px solid rgba(251,191,36,0.28);font-size:8.5px;font-weight:700;color:#fbbf24;}
        .wl-subtitle{flex-shrink:0;font-size:9.5px;font-weight:600;color:#a1a1aa;margin:0 0 10px;line-height:1.35;}
        #wl-tasks-list{flex:1 1 auto;min-height:0;width:100%;display:flex;flex-direction:column;gap:6px;overflow-y:auto;padding:0 4px 12px 1px;box-sizing:border-box;-webkit-overflow-scrolling:touch;scrollbar-width:thin;scrollbar-color:rgba(255,255,255,0.18) transparent;}
        #wl-tasks-list::-webkit-scrollbar{width:3px;}
        #wl-tasks-list::-webkit-scrollbar-track{background:transparent;}
        #wl-tasks-list::-webkit-scrollbar-thumb{background:rgba(255,255,255,0.18);border-radius:3px;}
        .wl-section-head{display:flex;align-items:center;justify-content:space-between;padding:3px 2px 1px;}
        .wl-section-title{display:inline-flex;align-items:center;gap:5px;font-size:8.5px;font-weight:800;text-transform:uppercase;letter-spacing:0.55px;color:#a1a1aa;}
        .wl-section-tag{font-size:8px;font-weight:700;color:#a1a1aa;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.08);padding:1.5px 6px;border-radius:5px;}
        .wl-req-collapsed-bar,.wl-spoiler-toggle{width:100%;padding:8px 10px;border-radius:11px;display:flex;align-items:center;justify-content:space-between;cursor:pointer;box-sizing:border-box;}
        .wl-req-collapsed-bar{background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.1);}
        .wl-req-collapsed-bar.all-done{background:linear-gradient(135deg,rgba(52,199,89,0.12) 0%,rgba(18,18,24,0.7) 100%);border-color:rgba(74,222,128,0.35);}
        .wl-req-collapsed-left{display:flex;align-items:center;gap:6px;font-size:9.5px;font-weight:800;color:#e4e4e7;text-transform:uppercase;}
        .wl-req-collapsed-right{display:flex;align-items:center;gap:6px;font-size:9px;font-weight:700;color:#a1a1aa;}
        .wl-spoiler-toggle{margin-top:4px;background:linear-gradient(135deg,rgba(251,191,36,0.09) 0%,rgba(18,18,24,0.7) 100%);border:1px solid rgba(251,191,36,0.25);}
        .wl-spoiler-left{display:flex;align-items:center;gap:6px;font-size:9.5px;font-weight:800;color:#fbbf24;text-transform:uppercase;}
        .wl-spoiler-right{display:flex;align-items:center;gap:6px;font-size:9px;font-weight:700;color:#fde68a;}
        .wl-spoiler-chevron{transition:transform 0.2s ease;font-size:9px;}
        .wl-spoiler-toggle.open .wl-spoiler-chevron{transform:rotate(180deg);}
        .wl-spoiler-body{display:flex;flex-direction:column;gap:6px;margin-top:2px;}
        .wl-spoiler-body.collapsed{display:none;}
        .wl-task-card{display:flex;align-items:center;gap:9px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);border-radius:11px;padding:7.5px 9px;text-align:left;box-sizing:border-box;transition:border-color 0.2s,background 0.2s,box-shadow 0.2s;}
        .wl-task-card.is-extra-card{background:rgba(251,191,36,0.025);border-color:rgba(251,191,36,0.14);}
        .wl-task-card.is-done{background:linear-gradient(135deg,rgba(52,199,89,0.14) 0%,rgba(16,185,129,0.04) 100%);border-color:rgba(74,222,128,0.4);}
        .wl-task-left{display:flex;align-items:center;gap:9px;flex:1;min-width:0;cursor:pointer;}
        .wl-task-icon{width:30px;height:30px;border-radius:8px;display:flex;align-items:center;justify-content:center;font-size:13px;flex-shrink:0;overflow:hidden;}
        .wl-task-icon img{width:20px;height:20px;object-fit:contain;border-radius:4px;}
        .wl-task-info{display:flex;flex-direction:column;gap:1.5px;flex:1;min-width:0;}
        .wl-task-title{font-size:11px;font-weight:700;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
        .wl-task-sub{font-size:9px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
        .wl-pill-btn{flex-shrink:0;padding:5px 9px;border-radius:8px;font-size:9.5px;font-weight:700;color:#fff;background:linear-gradient(135deg,rgba(139,92,246,0.52) 0%,rgba(109,40,217,0.36) 100%);border:1px solid rgba(196,181,253,0.48);cursor:pointer;display:inline-flex;align-items:center;gap:4px;white-space:nowrap;}
        .wl-pill-btn.is-extra-btn{background:linear-gradient(135deg,rgba(251,191,36,0.28) 0%,rgba(217,119,6,0.18) 100%);border-color:rgba(251,191,36,0.45);color:#fde68a;}
        .wl-pill-btn.step-verify{background:linear-gradient(135deg,rgba(139,92,246,0.72) 0%,rgba(109,40,217,0.55) 100%);border-color:rgba(216,180,254,0.68);color:#fff;}
        .wl-pill-btn.step-done{background:linear-gradient(135deg,rgba(52,199,89,0.28) 0%,rgba(16,185,129,0.16) 100%);border-color:rgba(74,222,128,0.48);color:#4ade80;cursor:default;}
        .wl-footer-actions{flex-shrink:0;width:100%;margin-top:10px;padding-top:10px;border-top:1px solid rgba(255,255,255,0.08);display:flex;flex-direction:column;align-items:center;gap:6px;}
        .wl-btn-claim{width:100%;padding:10.5px 14px;border-radius:10px;background:linear-gradient(135deg,rgba(139,92,246,0.58) 0%,rgba(109,40,217,0.42) 100%);border:1px solid rgba(216,180,254,0.58);box-shadow:0 4px 16px rgba(124,58,237,0.38);color:#fff;font-size:11px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;}
        .wl-btn-claim.is-locked{opacity:0.38;filter:grayscale(70%);box-shadow:none;}
        .wl-btn-close{background:transparent;border:none;color:#a1a1aa;font-size:10.5px;font-weight:600;padding:6px 14px;cursor:pointer;}
    </style>
    <div class="wl-modal-box">
        ${isAdminTest ? '<div class="wl-admin-pill">ADMIN TEST</div>' : ''}
        <div class="wl-head">${escapeHTML(welcomeConfig.title || 'ПОЛУЧИ КЕЙС БЕСПЛАТНО!')}</div>
        <div class="wl-case-showcase"><div class="wl-case-img-wrap" id="wl-case-img-wrap"></div><div class="wl-case-name-pill" id="wl-current-case"></div></div>
        <div class="wl-subtitle">${escapeHTML(welcomeConfig.subtitle || 'Выполни простые действия и забери скин прямо сейчас')}</div>
        <div id="wl-tasks-list"></div>
        <div class="wl-footer-actions">
            <button id="wl-claim-btn" class="wl-btn-claim is-locked"><i class="fa-solid fa-lock" style="font-size:9.5px;"></i> ${escapeHTML(btnClaimPrefix)}</button>
            <button id="wl-close-btn" class="wl-btn-close">Закрыть</button>
        </div>
    </div>`;
    document.body.appendChild(overlay);

    const listEl = overlay.querySelector('#wl-tasks-list');
    const claimBtn = overlay.querySelector('#wl-claim-btn');
    const caseImgWrap = overlay.querySelector('#wl-case-img-wrap');
    const currentCaseEl = overlay.querySelector('#wl-current-case');

    const updateRewardUI = () => {
        const tier = getCurrentTier();
        const imgUrl = getCaseImageUrl(tier);
        const changed = lastRenderedCaseName && lastRenderedCaseName !== tier.case_name;
        lastRenderedCaseName = tier.case_name;

        caseImgWrap.innerHTML = imgUrl
            ? `<img src="${escapeHTML(imgUrl)}" class="wl-case-img ${changed ? 'pop' : ''}" alt="">`
            : `<i class="fa-solid fa-gift ${changed ? 'pop' : ''}" style="font-size:46px;color:#d8b4fe;"></i>`;
        currentCaseEl.innerHTML = `${completedExtra.size > 0 ? '<i class="fa-solid fa-bolt"></i>' : '<i class="fa-solid fa-box-open"></i>'} <span>${escapeHTML(tier.case_name)}</span>`;
        claimBtn.classList.toggle('is-locked', !(inChannel && inChat));
        claimBtn.innerHTML = `<i class="fa-solid ${inChannel && inChat ? 'fa-bolt' : 'fa-lock'}" style="${inChannel && inChat ? 'color:#fbbf24;' : ''}font-size:9.5px;"></i> ${escapeHTML(btnClaimPrefix)}`;
    };

    const renderTaskCardHtml = (t, idx, isExtra) => {
        const isDone = t.type === 'tg_channel' ? inChannel : (t.type === 'tg_chat' ? inChat : completedExtra.has(t.id));
        const isVisited = visitedTasks.has(t.id);
        const subText = isDone ? (isExtra ? 'Выполнено • Кейс улучшен' : 'Подписка подтверждена') : (isExtra ? (t.badge || 'Улучшает награду') : 'Нужно для получения кейса');
        const subColor = isDone ? '#4ade80' : (isExtra ? '#fbbf24' : '#a1a1aa');
        const col = t.color || '#9146FF';
        const iconInner = t.icon_url ? `<img src="${escapeHTML(t.icon_url)}" alt="">` : `<i class="${escapeHTML(t.icon || 'fa-solid fa-link')}"></i>`;
        const pillClass = isDone ? 'step-done' : (isVisited ? 'step-verify' : (isExtra ? 'is-extra-btn' : ''));
        const pillHtml = isDone ? '<i class="fa-solid fa-check" style="font-size:8.5px;"></i> Готово' : (isVisited ? 'Проверить <i class="fa-solid fa-chevron-right" style="font-size:7.5px;"></i>' : 'Перейти <i class="fa-solid fa-chevron-right" style="font-size:7.5px;"></i>');
        const anim = isFirstRender ? `opacity:0;animation:wlCardPop 0.28s cubic-bezier(0.16,1,0.3,1) ${idx * 35}ms forwards;` : '';

        return `<div class="wl-task-card ${isExtra ? 'is-extra-card' : ''} ${isDone ? 'is-done' : ''}" data-id="${t.id}" style="${anim}">
            <div class="wl-task-left">
                <div class="wl-task-icon" style="background:${isDone ? 'rgba(52,199,89,0.16)' : col + '20'};border:1px solid ${isDone ? 'rgba(74,222,128,0.4)' : col + '45'};color:${isDone ? '#4ade80' : col};">${iconInner}</div>
                <div class="wl-task-info"><div class="wl-task-title">${escapeHTML(t.title)}</div><div class="wl-task-sub" style="color:${subColor};">${escapeHTML(subText)}</div></div>
            </div>
            <button class="wl-pill-btn ${pillClass}" data-id="${t.id}">${pillHtml}</button>
        </div>`;
    };

    const checkTgSubs = () => {
        if (pendingSubCheck) return pendingSubCheck;
        pendingSubCheck = (async () => {
            try {
                const res = await makeApiRequest('/api/v1/welcome/check_tg', {}, 'POST', true);
                if (!res || res.api_error) {
                    if (res) {
                        if (res.in_channel) inChannel = true;
                        if (res.in_chat) inChat = true;
                    }
                    return { apiError: true };
                }
                inChannel = Boolean(res.in_channel);
                inChat = Boolean(res.in_chat);
                return { apiError: false };
            } catch {
                return { apiError: true };
            } finally {
                pendingSubCheck = null;
                if (document.getElementById('matrix-event-modal')) {
                    renderTasks();
                    updateRewardUI();
                }
            }
        })();
        return pendingSubCheck;
    };

    const renderTasks = () => {
        const reqDone = (inChannel ? 1 : 0) + (inChat ? 1 : 0);
        const allReqDone = requiredTasks.length > 0 && reqDone >= requiredTasks.length;
        let html = '';

        if (requiredTasks.length > 0) {
            if (isExtraOpen) {
                html += `<div class="wl-req-collapsed-bar ${allReqDone ? 'all-done' : ''}" id="wl-req-spoiler-btn"><span class="wl-req-collapsed-left"><i class="fa-solid ${allReqDone ? 'fa-circle-check' : 'fa-shield-halved'}" style="color:${allReqDone ? '#4ade80' : '#d8b4fe'};"></i><span>Обязательно для кейса</span></span><span class="wl-req-collapsed-right" style="color:${allReqDone ? '#4ade80' : '#a1a1aa'};"><span>${reqDone}/${requiredTasks.length}</span><i class="fa-solid fa-chevron-down" style="font-size:9px;"></i></span></div>`;
            } else {
                html += `<div class="wl-section-head"><span class="wl-section-title"><i class="fa-solid fa-shield-halved" style="color:#d8b4fe;"></i> Обязательно для кейса</span><span class="wl-section-tag">${reqDone}/${requiredTasks.length}</span></div>` + requiredTasks.map((t, i) => renderTaskCardHtml(t, i, false)).join('');
            }
        }
        if (extraTasks.length > 0) {
            html += `<div class="wl-spoiler-toggle ${isExtraOpen ? 'open' : ''}" id="wl-extra-spoiler-btn"><span class="wl-spoiler-left"><i class="fa-solid fa-arrow-trend-up"></i><span>Улучшить кейс • По желанию</span></span><span class="wl-spoiler-right"><span>+${completedExtra.size}/${extraTasks.length}</span><i class="fa-solid fa-chevron-down wl-spoiler-chevron"></i></span></div><div class="wl-spoiler-body ${isExtraOpen ? '' : 'collapsed'}">${extraTasks.map((t, i) => renderTaskCardHtml(t, requiredTasks.length + i, true)).join('')}</div>`;
        }

        listEl.innerHTML = html;
        isFirstRender = false;

        listEl.querySelector('#wl-req-spoiler-btn')?.addEventListener('click', () => {
            isExtraOpen = false;
            window.Telegram?.WebApp?.HapticFeedback?.impactOccurred?.('light');
            renderTasks(); listEl.scrollTo({ top: 0, behavior: 'smooth' });
        });
        listEl.querySelector('#wl-extra-spoiler-btn')?.addEventListener('click', () => {
            isExtraOpen = !isExtraOpen;
            window.Telegram?.WebApp?.HapticFeedback?.impactOccurred?.('light');
            renderTasks(); listEl.scrollTo({ top: 0, behavior: 'smooth' });
        });

        listEl.querySelectorAll('.wl-task-left').forEach(leftEl => {
            leftEl.onclick = () => {
                const task = tasks.find(x => x.id === leftEl.closest('.wl-task-card')?.dataset.id);
                if (!task) return;
                openTaskUrl(task.url);
                if (!visitedTasks.has(task.id)) {
                    visitedTasks.add(task.id);
                    visitedAt.set(task.id, Date.now());
                    renderTasks();
                }
            };
        });

        listEl.querySelectorAll('.wl-pill-btn').forEach(btn => {
            btn.onclick = async (e) => {
                e.stopPropagation();
                const task = tasks.find(x => x.id === btn.dataset.id);
                if (!task) return;
                const isDone = (task.type === 'tg_channel' && inChannel) || (task.type === 'tg_chat' && inChat) || completedExtra.has(task.id);
                if (isDone) return;

                window.Telegram?.WebApp?.HapticFeedback?.impactOccurred?.('light');
                if (!visitedTasks.has(task.id)) {
                    visitedTasks.add(task.id);
                    visitedAt.set(task.id, Date.now());
                    openTaskUrl(task.url);
                    renderTasks();
                    return;
                }

                btn.disabled = true;
                btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin" style="font-size:9px;"></i>';

                if (task.type === 'tg_channel' || task.type === 'tg_chat') {
                    const checkRes = await checkTgSubs();
                    const nowDone = task.type === 'tg_channel' ? inChannel : inChat;
                    if (!nowDone) {
                        window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('error');
                        if (checkRes.apiError) {
                            showWelcomeNotice('error', 'Сервер Telegram не ответил', 'Не удалось проверить участие из-за задержки сети.<br>Нажми <b>«Проверить»</b> ещё раз через пару секунд.');
                        } else {
                            showWelcomeNotice(
                                'error',
                                task.type === 'tg_channel' ? 'Нет подписки' : 'Ты ещё не в чате',
                                task.type === 'tg_channel'
                                    ? 'Подписка на канал ещё не найдена.<br>Подпишись и нажми <b>«Проверить»</b>.'
                                    : 'Вступи в наш Telegram-чат и нажми <b>«Проверить»</b>.'
                            );
                        }
                    }
                } else {
                    const elapsed = Date.now() - (visitedAt.get(task.id) || 0);
                    if (elapsed < EXTRA_MIN_WAIT_MS) {
                        btn.disabled = false;
                        renderTasks();
                        window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('error');
                        showWelcomeNotice(
                            'error',
                            'Подписка ещё не обновилась',
                            'Перейди по ссылке, выполни задание и нажми <b>«Проверить»</b> через пару секунд.'
                        );
                        return;
                    }
                    setTimeout(() => {
                        completedExtra.add(task.id);
                        window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('success');
                        renderTasks();
                        updateRewardUI();
                    }, 900);
                }
            };
        });
    };

    const handleAutoReturnCheck = () => {
        if (document.hidden || !document.getElementById('matrix-event-modal') || (inChannel && inChat)) return;
        clearTimeout(returnDebounceTimer);
        returnDebounceTimer = setTimeout(() => checkTgSubs(), 350);
    };
    document.addEventListener('visibilitychange', handleAutoReturnCheck);
    window.addEventListener('focus', handleAutoReturnCheck);

    const closeModal = () => {
        clearTimeout(returnDebounceTimer);
        document.removeEventListener('visibilitychange', handleAutoReturnCheck);
        window.removeEventListener('focus', handleAutoReturnCheck);
        if (isAdminTest) {
            window._welcomeClosedThisLoad = true;
            AppCache.setRaw('welcome_skip_next_reload', 'true', 'session');
        } else {
            AppCache.setRaw('matrix_dismissed', 'true', 'session');
        }
        overlay.style.opacity = '0'; overlay.style.transition = 'opacity 0.16s ease';
        setTimeout(() => overlay.remove(), 160);
    };

    overlay.querySelector('#wl-close-btn').onclick = closeModal;
    overlay.onclick = (e) => { if (e.target === overlay) closeModal(); };

    const executeClaim = async () => {
        claimBtn.disabled = true;
        claimBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin" style="font-size:9.5px;"></i> Выдаём...';
        try {
            const res = await makeApiRequest('/api/v1/welcome/claim', { completed_extra_ids: Array.from(completedExtra) }, 'POST', true);
            clearTimeout(returnDebounceTimer);
            document.removeEventListener('visibilitychange', handleAutoReturnCheck);
            window.removeEventListener('focus', handleAutoReturnCheck);
            if (isAdminTest) window._welcomeClosedThisLoad = true;
            else AppCache.setRaw('matrix_dismissed', 'true', 'session');

            AppCache.setRaw('force_open_shop', 'true', 'local');
            AppCache.clearData();

            window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('success');
            showWelcomeNotice('success', 'Кейс выдан', `Тебе начислен <b style="color:#fbbf24;">${escapeHTML(res.case_name)}</b>.<br>Открывай его прямо сейчас в магазине!`, 'Перейти к кейсам', () => window.location.reload());
        } catch (e) {
            claimBtn.disabled = false;
            updateRewardUI();
            window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('error');
            showWelcomeNotice('error', 'Ошибка', escapeHTML(e.message || 'Не удалось выдать кейс. Попробуй позже.'));
        }
    };

    const showSkipExtraDialog = (nextTier) => {
        document.getElementById('wl-skip-warn-overlay')?.remove();
        const curTier = getCurrentTier();
        const remaining = Math.max(1, nextTier.min_extra - completedExtra.size);
        const remWord = declOfNum(remaining, ['задание', 'задания', 'заданий']);
        const nextImg = getCaseImageUrl(nextTier);
        const curClean = String(curTier.case_name || '').replace(/^(Кейс|Case)\s*\|\s*/i, '').trim();
        const nextClean = String(nextTier.case_name || '').replace(/^(Кейс|Case)\s*\|\s*/i, '').trim();

        const visualHtml = nextImg
            ? `<img src="${escapeHTML(nextImg)}" style="max-height:138px;max-width:210px;object-fit:contain;margin-bottom:10px;filter:drop-shadow(0 8px 22px rgba(251,191,36,0.38));" alt="">`
            : `<div style="font-size:36px;margin-bottom:10px;line-height:1;"><i class="fa-solid fa-arrow-trend-up" style="color:#fbbf24;filter:drop-shadow(0 0 10px rgba(251,191,36,0.5));"></i></div>`;

        const dlg = document.createElement('div');
        dlg.id = 'wl-skip-warn-overlay';
        dlg.style.cssText = 'position:fixed;inset:0;background:rgba(4,4,7,0.88);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:14px;box-sizing:border-box;animation:wlOverlayFade 0.16s ease-out forwards;';
        dlg.innerHTML = `<div style="width:90%;max-width:310px;text-align:center;animation:wlModalPop 0.22s cubic-bezier(0.16,1,0.3,1) forwards;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Display','Segoe UI',Roboto,sans-serif;">
            ${visualHtml}
            <div style="font-size:16px;font-weight:900;color:#fff;margin-bottom:8px;line-height:1.2;">Погоди, кейс можно улучшить!</div>
            <div style="font-size:11.5px;color:#e4e4e7;line-height:1.45;margin-bottom:18px;">
                <div style="margin-bottom:8px;">Ты пропустил бонусные задания!</div>
                <div>
                    Выполни ещё <b style="color:#fbbf24;white-space:nowrap;">${remaining}&nbsp;${remWord}</b> и вместо<br>
                    <span style="color:#fff;font-weight:700;white-space:nowrap;">«${escapeHTML(curClean)}»</span> заберёшь кейс <b style="color:#fbbf24;white-space:nowrap;">«${escapeHTML(nextClean)}»</b>.
                </div>
            </div>
            <button id="wl-go-extra-btn" style="width:100%;padding:11px 14px;border-radius:11px;background:linear-gradient(135deg,rgba(251,191,36,0.94) 0%,rgba(245,158,11,0.9) 100%);border:1px solid rgba(254,240,138,0.65);color:#000;font-size:11.5px;font-weight:800;cursor:pointer;margin-bottom:8px;display:inline-flex;align-items:center;justify-content:center;gap:6px;">
                <i class="fa-solid fa-bolt"></i> Выполнить и улучшить кейс
            </button>
            <button id="wl-force-claim-btn" style="width:100%;padding:9.5px 14px;border-radius:11px;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.12);color:#a1a1aa;font-size:10.5px;font-weight:600;cursor:pointer;">
                Забрать «${escapeHTML(curClean)}» без улучшений
            </button>
        </div>`;

        const closeDlg = () => {
            dlg.style.opacity = '0';
            dlg.style.transition = 'opacity 0.15s ease';
            setTimeout(() => dlg.remove(), 150);
        };

        dlg.querySelector('#wl-go-extra-btn').onclick = () => {
            closeDlg();
            isExtraOpen = true;
            window.Telegram?.WebApp?.HapticFeedback?.impactOccurred?.('medium');
            renderTasks();
            requestAnimationFrame(() => {
                listEl.querySelector('#wl-extra-spoiler-btn')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                listEl.querySelectorAll('.wl-task-card.is-extra-card:not(.is-done)').forEach(card => {
                    card.style.borderColor = '#fbbf24';
                    card.style.boxShadow = '0 0 12px rgba(251,191,36,0.35)';
                    setTimeout(() => { card.style.borderColor = ''; card.style.boxShadow = ''; }, 1800);
                });
            });
        };

        dlg.querySelector('#wl-force-claim-btn').onclick = () => {
            closeDlg();
            executeClaim();
        };

        dlg.onclick = (e) => { if (e.target === dlg) closeDlg(); };
        document.body.appendChild(dlg);
    };

    claimBtn.onclick = async () => {
        if (!inChannel || !inChat) {
            const checkRes = await checkTgSubs();
            if (!inChannel || !inChat) {
                window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('error');
                showWelcomeNotice(
                    'error',
                    checkRes.apiError ? 'Задержка проверки' : 'Условия не выполнены',
                    checkRes.apiError
                        ? 'Telegram API временно не ответил. Нажми кнопку ещё раз через пару секунд.'
                        : 'Подпишись на <b>Telegram-канал</b> и вступи в <b>чат</b>, чтобы забрать кейс.'
                );
                return;
            }
        }

        const nextTier = getNextTier();
if (extraTasks.length > 0 && completedExtra.size < extraTasks.length && nextTier) {
    window.Telegram?.WebApp?.HapticFeedback?.impactOccurred?.('light');
    showSkipExtraDialog(nextTier);
    return;
}

        executeClaim();
    };

    renderTasks();
    updateRewardUI();
    checkTgSubs();
}
// ================================================================
// ЧАСТЬ 3: МАГАЗИН, КЕЙСЫ, РУЛЕТКА, ДРОП, ВЫВОД/ЗАМЕНА И КУПОНЫ
// ================================================================

// ================================================================
// ЗВУКОВОЙ ДВИЖОК (ПРОЦЕДУРНЫЙ WEB AUDIO — БЕЗ ЗАГРУЗКИ ФАЙЛОВ)
// ================================================================
const SoundFX = (() => {
    let masterGain = null;
    let compressor = null;
    let noiseBuffer = null;
    let muted = AppCache.getRaw('hl_sfx_muted') === 'true';
    let lastTapTs = 0;

    function getCtx() {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        if (!window._introAudioCtx || window._introAudioCtx.state === 'closed') {
            window._introAudioCtx = new AudioCtx();
        }
        const ctx = window._introAudioCtx;
        if (!masterGain || masterGain.context !== ctx) {
            compressor = ctx.createDynamicsCompressor();
            compressor.threshold.value = -16;
            compressor.knee.value = 18;
            compressor.ratio.value = 6;
            compressor.attack.value = 0.003;
            compressor.release.value = 0.12;

            masterGain = ctx.createGain();
            masterGain.gain.value = muted ? 0.0001 : 0.85;

            masterGain.connect(compressor);
            compressor.connect(ctx.destination);
        }
        return ctx;
    }

    function getNoiseBuffer(ctx) {
        if (noiseBuffer && noiseBuffer.sampleRate === ctx.sampleRate) return noiseBuffer;
        const len = Math.floor(ctx.sampleRate * 0.4);
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const data = buf.getChannelData(0);
        for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
        noiseBuffer = buf;
        return buf;
    }

    function unlock() {
        const ctx = getCtx();
        if (!ctx) return null;
        if (ctx.state === 'suspended') {
            ctx.resume().catch(() => {});
        }
        return ctx;
    }

    // Авто-разблокировка на первом касании (критично для iPhone)
    const onFirstGesture = () => unlock();
    document.addEventListener('pointerdown', onFirstGesture, { once: true, capture: true, passive: true });
    document.addEventListener('touchstart', onFirstGesture, { once: true, capture: true, passive: true });

    // 1. Тихий, дорогой тактильный клик интерфейса
    function tap(variant = 'soft') {
        if (muted || document.hidden) return;
        const nowMs = performance.now();
        if (nowMs - lastTapTs < 45) return;
        lastTapTs = nowMs;

        const ctx = unlock();
        if (!ctx || ctx.state !== 'running') return;
        const t = ctx.currentTime;

        const isTab = variant === 'tab';
        const isToggle = variant === 'toggle';

        // Короткий мягкий корпус
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        const fStart = isTab ? 520 : (isToggle ? 460 : 390);
        const fEnd = isTab ? 220 : (isToggle ? 260 : 155);
        osc.frequency.setValueAtTime(fStart, t);
        osc.frequency.exponentialRampToValueAtTime(fEnd, t + 0.024);

        const vol = isTab ? 0.045 : 0.036;
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.linearRampToValueAtTime(vol, t + 0.002);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.028);

        osc.connect(gain);
        gain.connect(masterGain);
        osc.start(t);
        osc.stop(t + 0.032);

        // Микро-щелчок (приглушённое «стекло/карбон»)
        const src = ctx.createBufferSource();
        src.buffer = getNoiseBuffer(ctx);
        const flt = ctx.createBiquadFilter();
        flt.type = 'bandpass';
        flt.frequency.setValueAtTime(isTab ? 2800 : 2100, t);
        flt.Q.value = 2.6;

        const nGain = ctx.createGain();
        nGain.gain.setValueAtTime(0.0001, t);
        nGain.gain.linearRampToValueAtTime(0.018, t + 0.0015);
        nGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.012);

        src.connect(flt);
        flt.connect(nGain);
        nGain.connect(masterGain);
        src.start(t);
        src.stop(t + 0.016);
    }

    // 2. Старт прокрута рулетки (тяжёлый замок + плавный воздушный разгон)
    function rouletteStart() {
        if (muted || document.hidden) return;
        const ctx = unlock();
        if (!ctx) return;
        const t = ctx.currentTime;

        // Глубокий импульс запуска
        const sub = ctx.createOscillator();
        const subGain = ctx.createGain();
        sub.type = 'sine';
        sub.frequency.setValueAtTime(135, t);
        sub.frequency.exponentialRampToValueAtTime(48, t + 0.18);
        subGain.gain.setValueAtTime(0.0001, t);
        subGain.gain.linearRampToValueAtTime(0.22, t + 0.012);
        subGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
        sub.connect(subGain);
        subGain.connect(masterGain);
        sub.start(t);
        sub.stop(t + 0.24);

        // Щелчок затвора
        const latch = ctx.createOscillator();
        const latchGain = ctx.createGain();
        latch.type = 'triangle';
        latch.frequency.setValueAtTime(920, t);
        latch.frequency.exponentialRampToValueAtTime(240, t + 0.045);
        latchGain.gain.setValueAtTime(0.0001, t);
        latchGain.gain.linearRampToValueAtTime(0.09, t + 0.003);
        latchGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
        latch.connect(latchGain);
        latchGain.connect(masterGain);
        latch.start(t);
        latch.stop(t + 0.055);

        // Мягкий свист разгона барабана
        const whoosh = ctx.createBufferSource();
        whoosh.buffer = getNoiseBuffer(ctx);
        const wFlt = ctx.createBiquadFilter();
        wFlt.type = 'bandpass';
        wFlt.Q.value = 1.6;
        wFlt.frequency.setValueAtTime(260, t);
        wFlt.frequency.exponentialRampToValueAtTime(1450, t + 0.22);
        wFlt.frequency.exponentialRampToValueAtTime(520, t + 0.36);

        const wGain = ctx.createGain();
        wGain.gain.setValueAtTime(0.0001, t);
        wGain.gain.linearRampToValueAtTime(0.07, t + 0.08);
        wGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.36);

        whoosh.connect(wFlt);
        wFlt.connect(wGain);
        wGain.connect(masterGain);
        whoosh.start(t);
        whoosh.stop(t + 0.38);
    }

    // 3. Тик рулетки, привязанный к реальной скорости (speed01: 1 = максимум, 0 = финиш)
    function rouletteTick(speed01 = 0.5, rarity = 'common') {
        if (muted || document.hidden) return;
        const ctx = unlock();
        if (!ctx || ctx.state !== 'running') return;
        const t = ctx.currentTime;
        const s = Math.max(0, Math.min(1, speed01));

        // Механический корпус: быстрее = выше и суше, медленнее = глубже и весомее
        const body = ctx.createOscillator();
        const bodyGain = ctx.createGain();
        body.type = 'triangle';
        const baseFreq = 520 + s * 420 + (Math.random() - 0.5) * 18;
        const endFreq = 140 + s * 130;
        const decay = 0.022 + (1 - s) * 0.022;

        body.frequency.setValueAtTime(baseFreq, t);
        body.frequency.exponentialRampToValueAtTime(endFreq, t + decay);

        const vol = 0.07 + (1 - s) * 0.055; // в конце чуть выразительнее для саспенса
        bodyGain.gain.setValueAtTime(0.0001, t);
        bodyGain.gain.linearRampToValueAtTime(vol, t + 0.0018);
        bodyGain.gain.exponentialRampToValueAtTime(0.0001, t + decay + 0.005);

        body.connect(bodyGain);
        bodyGain.connect(masterGain);
        body.start(t);
        body.stop(t + decay + 0.01);

        // Чёткий «зубец» храповика
        const click = ctx.createBufferSource();
        click.buffer = getNoiseBuffer(ctx);
        const flt = ctx.createBiquadFilter();
        flt.type = 'bandpass';
        flt.frequency.setValueAtTime(2400 + s * 2200, t);
        flt.Q.value = 3.2;

        const cGain = ctx.createGain();
        cGain.gain.setValueAtTime(0.0001, t);
        cGain.gain.linearRampToValueAtTime(0.045 + (1 - s) * 0.02, t + 0.001);
        cGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.011);

        click.connect(flt);
        flt.connect(cGain);
        cGain.connect(masterGain);
        click.start(t);
        click.stop(t + 0.014);

        // Лёгкий дорогой отблеск, когда на замедлении проплывает Red/Gold
        const r = String(rarity || '').toLowerCase();
        if (s < 0.45 && (r.includes('gold') || r.includes('red') || r.includes('ancient'))) {
            const glint = ctx.createOscillator();
            const gGain = ctx.createGain();
            glint.type = 'sine';
            glint.frequency.setValueAtTime(r.includes('gold') ? 2093 : 1568, t);
            gGain.gain.setValueAtTime(0.0001, t);
            gGain.gain.linearRampToValueAtTime(0.022, t + 0.004);
            gGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
            glint.connect(gGain);
            gGain.connect(masterGain);
            glint.start(t);
            glint.stop(t + 0.1);
        }
    }

    // 4. Финальное выпадение (подстраивается под редкость скина)
    function rouletteWin(rarity = 'blue') {
        if (muted || document.hidden) return;
        const ctx = unlock();
        if (!ctx) return;
        const t = ctx.currentTime;
        const r = String(rarity || '').toLowerCase();

        const isGold = r.includes('gold') || r.includes('immortal');
        const isHigh = isGold || r.includes('red') || r.includes('ancient');
        const isMid = r.includes('pink') || r.includes('legendary') || r.includes('purple') || r.includes('mythical');

        // Мягкий суб-бас удар на момент остановки
        const sub = ctx.createOscillator();
        const subGain = ctx.createGain();
        sub.type = 'sine';
        sub.frequency.setValueAtTime(isHigh ? 105 : 90, t);
        sub.frequency.exponentialRampToValueAtTime(isHigh ? 38 : 48, t + (isHigh ? 0.55 : 0.28));
        subGain.gain.setValueAtTime(0.0001, t);
        subGain.gain.linearRampToValueAtTime(isHigh ? 0.26 : 0.14, t + 0.012);
        subGain.gain.exponentialRampToValueAtTime(0.0001, t + (isHigh ? 0.65 : 0.32));
        sub.connect(subGain);
        subGain.connect(masterGain);
        sub.start(t);
        sub.stop(t + 0.7);

        // Аккорд по редкости (стеклянный тёплый тембр)
        const notes = isGold
            ? [587.33, 739.99, 880.0, 1108.73, 1318.51, 1760.0] // D major 9 — «золотой»
            : isHigh
                ? [523.25, 659.25, 783.99, 987.77, 1318.51]     // C major 9 — «тайное»
                : isMid
                    ? [440.0, 554.37, 659.25, 880.0]            // A major — «запрещённое/засекреченное»
                    : [523.25, 659.25, 783.99];                 // C triad — «армейское»

        const step = isHigh ? 0.055 : 0.048;
        const tail = isHigh ? 1.15 : (isMid ? 0.75 : 0.48);

        notes.forEach((freq, idx) => {
            const start = t + idx * step;
            const osc = ctx.createOscillator();
            const flt = ctx.createBiquadFilter();
            const gain = ctx.createGain();

            osc.type = idx === notes.length - 1 ? 'sine' : 'triangle';
            osc.frequency.setValueAtTime(freq, start);

            flt.type = 'lowpass';
            flt.frequency.setValueAtTime(3400, start);
            flt.frequency.exponentialRampToValueAtTime(900, start + tail);

            const peak = (isHigh ? 0.085 : 0.06) / (1 + idx * 0.12);
            gain.gain.setValueAtTime(0.0001, start);
            gain.gain.linearRampToValueAtTime(peak, start + 0.014);
            gain.gain.exponentialRampToValueAtTime(0.0001, start + tail);

            osc.connect(flt);
            flt.connect(gain);
            gain.connect(masterGain);
            osc.start(start);
            osc.stop(start + tail + 0.03);
        });
    }

    function setMuted(next) {
        muted = Boolean(next);
        AppCache.setRaw('hl_sfx_muted', muted ? 'true' : 'false', 'local');
        if (masterGain && window._introAudioCtx) {
            masterGain.gain.setValueAtTime(muted ? 0.0001 : 0.85, window._introAudioCtx.currentTime);
        }
        return muted;
    }

    return {
        unlock,
        tap,
        rouletteStart,
        rouletteTick,
        rouletteWin,
        setMuted,
        isMuted: () => muted
    };
})();

// Глобальный тихий отклик на нажатия кнопок, вкладок и карточек
if (!window._hlUiTapBound) {
    window._hlUiTapBound = true;
    document.addEventListener('pointerdown', (e) => {
        if (e.button && e.button !== 0) return;
        const target = e.target.closest('button, .toggle-option, .metro-tile, .case-img-wrap, .rfl-drop-card, .rfl-swap-card, #smart-filter-btn, #open-p2p-modal-btn, #shop-scroll-hint');
        if (!target || target.disabled) return;
        if (target.classList.contains('toggle-option')) SoundFX.tap('tab');
        else if (target.id === 'smart-filter-btn') SoundFX.tap('toggle');
        else SoundFX.tap('soft');
    }, { passive: true });
}

// ================================================================
// 13. ВИТРИНА МАГАЗИНА И УМНЫЙ ФИЛЬТР
// ================================================================
window.openFolder = (id) => loadCategory(id);

function formatItemName(name) {
    const idx = (name || '').indexOf('(');
    if (idx !== -1) {
        return `${escapeHTML(name.slice(0, idx).trim())}<span class="item-subtitle" style="display:block;margin-top:2px;font-size:10px;color:var(--primary-color);">${escapeHTML(name.slice(idx).trim())}</span>`;
    }
    return escapeHTML(name || '');
}

window.showCouponCaseInfo = function(caseName) {
    showShopModal({
        title: "🎟️ Купонный кейс",
        subtitle: `<b>"${escapeHTML(caseName)}"</b> невозможно купить за обычные монеты или билеты.<br><br>Он выдается <b>исключительно</b> во время стримов, на специальных ивентах, аукционах или лично от Валька в виде промокодов!<br><br>Следите за трансляциями, чтобы забрать его бесплатно.`,
        confirmText: "ПОНЯТНО",
        confirmClass: "btn-purple-modal",
        showCancel: false,
        onConfirm: (close) => close()
    });
};

window.calculateCaseProfitChance = async function(caseName, casePrice) {
    try {
        const contents = await makeApiRequest(`/api/v1/shop/case_contents?case_name=${encodeURIComponent(caseName)}`, {}, 'GET', true);
        if (Array.isArray(contents) && contents.length > 0) {
            let totalW = 0, goodW = 0;
            contents.forEach(item => {
                const w = parseFloat(item.chance_weight) || 0;
                totalW += w;
                if ((parseFloat(item.price_rub) || 0) >= casePrice * 0.4) goodW += w;
            });
            if (totalW > 0) return ((goodW / totalW) * 100).toFixed(1);
        }
    } catch {}
    return '--';
};

async function loadCategory(catId, preloadedData = null) {
    window.currentCategoryId = catId;
    if (catId === 2716312) isShopLoaded = true;
    const container = document.getElementById('shop-grid');
    if (!container) return;

    let hasCached = false;
    if (preloadedData) {
        const prev = JSON.stringify(itemsCache[catId] || null);
        itemsCache[catId] = preloadedData;
        if (prev !== JSON.stringify(preloadedData) || !container.children.length) renderItems(preloadedData);
        return;
    } else if (itemsCache[catId]) {
        renderItems(itemsCache[catId]);
        hasCached = true;
    } else {
        const stored = AppCache.getShopAll()[catId];
        if (Array.isArray(stored) && stored.length > 0) {
            itemsCache[catId] = stored;
            renderItems(stored);
            hasCached = true;
        }
    }

    if (!hasCached) {
        container.innerHTML = Array(6).fill('<div class="shop-item skeleton" style="height:180px;background:transparent;border-radius:12px;animation:pulse 1.5s infinite;"></div>').join('');
    }

    try {
        const items = await makeApiRequest(`/api/v1/shop/goods?category_id=${catId}`, {}, 'GET', true);
        if (window.currentCategoryId !== catId) return;

        const imgs = (items || []).map(i => i.replaced_image_url || i.image_url).filter(Boolean);
        if (imgs.length) await preloadImages(imgs);

        if (JSON.stringify(itemsCache[catId] || []) !== JSON.stringify(items)) {
            itemsCache[catId] = items;
            AppCache.setShopCategory(catId, items);
            renderItems(items);
        }
    } catch (e) {
        console.warn("Фоновое обновление кейсов не удалось:", e);
        if (!hasCached) {
            container.innerHTML = '<div style="grid-column:1/-1;text-align:center;color:#ff3b30;padding:20px;">Ошибка загрузки</div>';
        }
    }
}

function renderItems(items) {
    if (!Array.isArray(items)) items = [];
    const activeUpg = (window.activeCaseUpgrade && ['active', 'ready'].includes(window.activeCaseUpgrade.status))
        ? window.activeCaseUpgrade : null;

    const isItemFree = (name) => getAvailableCouponsForCase(name).length > 0;
    const isItemUpgrading = (name) => Boolean(
        activeUpg && String(activeUpg.current_case_tag || '').trim().toLowerCase() === String(name || '').trim().toLowerCase()
    );

    items = items.filter(item => !item.is_secret || isItemFree(item.name) || isItemUpgrading(item.name));

    const container = document.getElementById('shop-grid');
    if (!container) return;
    container.innerHTML = '';

    if (!items.length) {
        container.innerHTML = '<div style="grid-column:1/-1;text-align:center;color:#888;padding:20px;">Пусто</div>';
        return;
    }

    const score = userData.trust_score !== undefined ? parseFloat(userData.trust_score) : 30.0;
    const trustMultiplier = score < 30 ? 3 : (score >= 70 ? 1 : 2);

    if (window.isSmartFilterActive) {
        const curCoins = parseInt((document.getElementById('user-balance')?.textContent || '0').replace(/\s/g, ''), 10) || 0;
        const curTickets = parseFloat((document.getElementById('ticketStats')?.textContent || '0').replace(/\s/g, '').replace(',', '.')) || 0;
        items = items.filter(item => {
            if (item.is_folder || isItemFree(item.name) || isItemUpgrading(item.name)) return true;
            const orig = parseFloat(item.price) || 0;
            if (orig === 9999) return false;
            return curCoins >= orig * trustMultiplier || curTickets >= orig * 2 * trustMultiplier;
        });
    }

    if (!items.length) {
        container.innerHTML = `<div style="grid-column:1/-1;text-align:center;color:#8e8e93;padding:40px 10px;"><i class="fa-solid fa-wallet" style="font-size:32px;margin-bottom:12px;opacity:0.3;"></i><br><span style="font-size:14px;font-weight:800;color:#fff;">Не хватает баланса</span><br><span style="font-size:11px;opacity:0.7;">Пока что вы не можете позволить себе ни один кейс. Подкопите монет или билетов!</span></div>`;
        return;
    }

    const getCatOrder = (it) => {
        if (it.ui_category_order !== undefined && it.ui_category_order !== null) return Number(it.ui_category_order);
        return (parseFloat(it.price) || 0) === 9999 ? 9999 : 9998;
    };

    items.sort((a, b) => {
        if (Boolean(a.is_folder) !== Boolean(b.is_folder)) return a.is_folder ? -1 : 1;
        const ua = isItemUpgrading(a.name), ub = isItemUpgrading(b.name);
        if (ua !== ub) return ua ? -1 : 1;
        const fa = isItemFree(a.name), fb = isItemFree(b.name);
        if (fa !== fb) return fa ? -1 : 1;

        const oa = getCatOrder(a), ob = getCatOrder(b);
        if (oa !== ob) return oa - ob;
        const ca = Number(a.ui_category_id || 0), cb = Number(b.ui_category_id || 0);
        if (ca !== cb) return ca - cb;

        const pa = parseFloat(a.price) || 0, pb = parseFloat(b.price) || 0;
        if (pa === 9999 && pb !== 9999) return 1;
        if (pa !== 9999 && pb === 9999) return -1;
        return pa - pb;
    });

    const fragment = document.createDocumentFragment();
    const renderedSections = [];
    let freeHdr = false, lastCatKey = null, toggleAdded = false, secCounter = 0;

    const appendSectionHeader = (title, margin, includeInNav = true) => {
        const secId = `shop-cat-sec-${secCounter++}`;
        if (includeInNav) renderedSections.push({ id: secId, title });
        toggleAdded = true;
        const h = document.createElement('div');
        h.id = secId;
        h.style.cssText = `grid-column:1/-1;position:relative;margin:${margin};display:flex;align-items:center;justify-content:center;gap:15px;`;
        h.innerHTML = `<div style="flex-grow:1;height:1px;background:linear-gradient(to right,transparent,rgba(255,255,255,0.15));"></div><span class="shop-cat-title" style="font-size:14px;font-weight:800;color:#8e8e93;text-transform:uppercase;letter-spacing:1px;transition:color 0.3s,text-shadow 0.3s;">${title}</span><div style="flex-grow:1;height:1px;background:linear-gradient(to left,transparent,rgba(255,255,255,0.15));"></div>`;
        fragment.appendChild(h);
    };

    const innerWrapStyle = 'position:relative;width:100%;display:flex;flex-direction:column;overflow:hidden;border-radius:12px;padding-top:24px;flex-grow:1;';

    items.forEach(item => {
        const el = document.createElement('div');
        el.className = 'shop-item';
        el.style.cssText = 'background:transparent;box-shadow:none;border:none;padding-top:0;position:relative;overflow:visible;';

        const upperName = (item.name || '').toUpperCase();
        const isCase = upperName.includes('КЕЙС') || upperName.includes('CASE');
        const safeName = (item.name || '').replace(/'/g, "\\'").replace(/"/g, '&quot;');
        const safeImg = item.image_url || '';
        const cleanName = (item.name || '').replace(/^(Кейс|Case)\s*\|\s*/i, '').trim();

        const origPrice = parseFloat(item.price) || 0;
        const displayPrice = origPrice * trustMultiplier;
        const displayPriceTickets = origPrice * 2 * trustMultiplier;

        const coupons = getAvailableCouponsForCase(item.name);
        const ownedCount = coupons.length;
        const isFreeItem = ownedCount > 0;
        const isUpgradingThis = isCase && isItemUpgrading(item.name);
        const isTopGroup = isFreeItem || isUpgradingThis;
        const bypassCount = coupons.filter(c => typeof c === 'object' && c.bypass_lock === true).length;

        if (!item.is_folder) {
            if (isTopGroup) {
                if (!freeHdr) {
                    appendSectionHeader('Бесплатное открытие', '2px 0 10px 0', false);
                    freeHdr = true;
                }
            } else {
                const catName = item.ui_category_name || (origPrice === 9999 ? 'Купонные кейсы' : 'Основные кейсы');
                const catKey = String(item.ui_category_id ?? catName);
                if (catKey !== lastCatKey) {
                    const isFirstHeader = !toggleAdded;
                    const isCouponCat = origPrice === 9999 || /купон/i.test(catName);
                    appendSectionHeader(escapeHTML(catName), isFirstHeader ? '2px 0 4px 0' : '14px 0 4px 0', !isCouponCat);
                    lastCatKey = catKey;
                }
            }
        }

        if (item.is_folder) {
            el.innerHTML = `<div style="${innerWrapStyle}"><div class="item-title" style="position:absolute;top:-7px;left:50%;transform:translateX(-50%);width:max-content;font-size:13px;font-weight:800;color:#fff;text-align:center;white-space:nowrap;z-index:10;">${escapeHTML(cleanName)}</div><div class="item-image-wrapper" onclick="openFolder(${item.id})" style="width:100%;padding-top:100%;position:relative;background:transparent;cursor:pointer;"><img src="${safeImg}" class="item-image loaded" style="position:absolute;top:10%;left:10%;width:80%;height:80%;object-fit:contain;transition:opacity 0.3s;"></div><div class="item-info" style="padding:10px;display:flex;flex-direction:column;flex-grow:1;gap:4px;text-align:center;z-index:8;"><button class="action-btn btn-folder" onclick="openFolder(${item.id})" style="background:rgba(255,255,255,0.1);color:#fff;width:100%;height:34px;min-height:34px;margin-top:auto;border:none;border-radius:8px;font-weight:600;font-size:11px;">Открыть <i class="fa-solid fa-chevron-right" style="font-size:10px;margin-left:3px;"></i></button></div></div>`;
        } else if (isCase) {
            let topBadgeHtml = '';
            let buttonHtml = '';

            if (isUpgradingThis) {
                const done = Math.max(0, Number(activeUpg.progress || 0));
                const target = Math.max(1, Number(activeUpg.target_count || 1));
                const isExpired = Boolean(
                    activeUpg.status !== 'ready' && (
                        activeUpg.is_expired ||
                        (activeUpg.expires_at && new Date(activeUpg.expires_at) <= Date.now())
                    )
                );
                const isReady = activeUpg.status === 'ready' || (!isExpired && done >= target);
                const pct = Math.min(100, Math.round((done / target) * 100));
                const stepNum = activeUpg.step_level || 1;
                topBadgeHtml = isReady
                    ? `<div class="upg-top-badge is-ready"><i class="fa-solid fa-bolt"></i> Улучшение готово</div>`
                    : isExpired
                        ? `<div class="upg-top-badge is-active" style="color:#ff453a;border-color:rgba(255,69,58,0.45);"><i class="fa-solid fa-clock"></i> Время вышло</div>`
                        : `<div class="upg-top-badge is-active"><i class="fa-solid fa-angles-up"></i> Апгрейд · Шаг ${stepNum}</div>`;
                buttonHtml = `<div class="upg-card-progress ${isReady ? 'is-ready' : ''}"><div class="upg-card-progress-row"><span class="upg-step-lbl">Шаг ${stepNum}</span><span class="upg-count-lbl">${Math.min(done, target)}/${target}</span></div><div class="upg-card-bar-track"><div class="upg-card-bar-fill" style="width:${pct}%;"></div></div></div><div class="case-buttons-container" style="display:flex;width:100%;align-items:center;justify-content:center;"><button class="action-btn rfl-upg-btn ${isReady ? 'is-ready' : ''}" onclick="openCaseUpgradeModal()"><i class="fa-solid ${isReady ? 'fa-bolt' : 'fa-angles-up'} rfl-upg-ico"></i><span class="rfl-free-col"><span class="rfl-free-top">Открыть</span><span class="rfl-free-main">Улучшение</span></span></button></div>`;
            } else {
                if (ownedCount >= 1) {
                    const bypassTag = bypassCount > 0
                        ? `<div style="font-size:7px;font-weight:800;color:#FFD700;text-transform:uppercase;background:rgba(20,20,20,0.95);padding:2px 5px;border-radius:4px;border:1px solid rgba(255,215,0,0.4);line-height:1;display:flex;align-items:center;gap:3px;box-shadow:0 2px 6px rgba(0,0,0,0.7);"><i class="fa-solid fa-bolt" style="font-size:6px;"></i> ${bypassCount === ownedCount ? 'БЕЗ УСЛОВИЙ' : `${bypassCount} БЕЗ УСЛОВИЙ`}</div>`
                        : '';
topBadgeHtml = `<div style="position:relative;z-index:10;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;min-height:30px;gap:3px;margin-bottom:4px;white-space:nowrap;"><div style="font-size:8px;font-weight:900;color:#34c759;text-transform:uppercase;text-shadow:0 1px 4px #000,0 0 8px rgba(0,0,0,0.9);">Доступно: ${ownedCount} шт</div>${bypassTag}</div>`;                }

                if (isFreeItem) {
                    buttonHtml = `<div class="case-buttons-container" style="display:flex;width:100%;align-items:center;justify-content:center;"><button class="action-btn rfl-free-btn" onclick="openCase(${item.id},${origPrice},'${safeName}','${safeImg}','coins')"><i class="fa-solid fa-bolt rfl-free-bolt"></i><span class="rfl-free-col" style="display:flex;flex-direction:column;gap:3px;transform:translateY(-1.5px);"><span class="rfl-free-top">Открыть</span><span class="rfl-free-main">Бесплатно</span></span></button></div>`;
                } else if (origPrice === 9999) {
                    buttonHtml = `<div class="case-buttons-container" style="display:flex;width:100%;height:35px;align-items:center;justify-content:center;"><button class="action-btn" onclick="showCouponCaseInfo('${safeName}')" style="background:transparent;color:#9146FF;border:none;width:100%;height:100%;border-radius:12px;font-weight:900;font-size:11px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;text-transform:uppercase;cursor:pointer;"><i class="fa-solid fa-lock" style="font-size:14px;margin-bottom:2px;"></i>КУПОННЫЙ</button></div>`;
                } else {
                    const coinBtn = window.coinsPurchasesEnabled
                        ? `<button class="action-btn btn-buy" onclick="openCase(${item.id},${origPrice},'${safeName}','${safeImg}','coins')" style="background:linear-gradient(135deg,#ffd700 0%,#ffaa00 100%);color:#000;box-shadow:0 2px 10px rgba(255,204,0,0.2);width:100%;height:32px;min-height:32px;border:none;border-radius:8px;display:flex;align-items:center;justify-content:center;gap:2px;"><span style="font-size:13px;font-weight:900;margin-top:1px;">${displayPrice}</span><i class="fa-solid fa-coins" style="font-size:11px;color:#000!important;"></i></button>`
                        : `<button class="action-btn btn-disabled" onclick="customAlert('Покупки за монеты временно отключены 🛠')" style="background:rgba(255,255,255,0.05);color:rgba(255,255,255,0.3);width:100%;height:32px;min-height:32px;border:none;border-radius:8px;display:flex;align-items:center;justify-content:center;gap:4px;"><i class="fa-solid fa-lock" style="font-size:8px;"></i><span style="font-size:8px;font-weight:800;letter-spacing:0.5px;">ОТКЛЮЧЕНО</span></button>`;
                    buttonHtml = `<div class="case-buttons-container" style="display:flex;flex-direction:column;gap:6px;width:100%;">${coinBtn}<button class="action-btn btn-buy-tickets" onclick="openCase(${item.id},${origPrice * 2},'${safeName}','${safeImg}','tickets')" style="background:linear-gradient(135deg,#6a11cb 0%,#2575fc 100%);color:#fff;box-shadow:0 2px 10px rgba(37,117,252,0.2);width:100%;height:32px;min-height:32px;border:none;border-radius:8px;display:flex;align-items:center;justify-content:center;gap:2px;"><span style="font-size:13px;font-weight:900;margin-top:1px;">${displayPriceTickets}</span><i class="fa-solid fa-ticket" style="font-size:11px;color:#fff;"></i></button></div>`;
                }
            }

            const contentsPrice = origPrice === 9999 ? 'null' : displayPrice;
            el.innerHTML = `${topBadgeHtml}<div style="${innerWrapStyle}"><div class="item-title case-top-title" style="position:absolute;top:4px;left:50%;transform:translateX(-50%);z-index:1;white-space:nowrap;pointer-events:none;width:auto!important;max-width:95%!important;padding:2px 8px!important;font-weight:800;color:#fff;text-align:center;text-transform:uppercase;background:transparent!important;">${formatItemName(cleanName)}</div><div class="item-image-wrapper case-img-wrap" onclick="openCaseContents(event,'${safeName}',${contentsPrice})" style="background:transparent;padding-top:100%;"><div class="case-info-overlay" style="top:56%;padding-top:24px;background:linear-gradient(to bottom,rgba(0,0,0,0) 0px,rgba(0,0,0,0.65) 24px,rgba(0,0,0,0.9) 100%);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);-webkit-mask-image:linear-gradient(to bottom,transparent 0px,black 26px);mask-image:linear-gradient(to bottom,transparent 0px,black 26px);"><span>Посмотреть дроп</span></div><img src="${safeImg}" class="item-image case-zoom loaded" style="transform:scale(1.0) translateY(-12px) translateZ(0)!important;transform-origin:top center;border-radius:0!important;"></div><div class="item-info" style="padding:0 10px 10px 10px;flex-grow:1;position:relative;z-index:8;">${buttonHtml}</div></div>`;
        } else {
            const stockText = item.count === null ? '∞ шт.' : `${item.count} шт.`;
            let btnHtml = '';
            if (item.count === 0) btnHtml = `<button class="action-btn btn-disabled" disabled style="background:rgba(255,255,255,0.05);color:rgba(255,255,255,0.3);width:100%;height:32px;margin-top:auto;border:none;border-radius:8px;font-weight:600;font-size:11px;">Раскуплено</button>`;
            else if (!window.coinsPurchasesEnabled) btnHtml = `<button class="action-btn btn-disabled" onclick="customAlert('Покупки за монеты временно отключены 🛠')" style="background:rgba(255,255,255,0.05);color:rgba(255,255,255,0.3);width:100%;height:32px;margin-top:auto;border:none;border-radius:8px;font-weight:800;font-size:9px;display:flex;align-items:center;justify-content:center;gap:4px;"><i class="fa-solid fa-lock" style="font-size:9px;"></i> ОТКЛЮЧЕНО</button>`;
            else btnHtml = `<button class="action-btn btn-buy" onclick="buyItem(${item.id},${origPrice},'${safeName}','${safeImg}')" style="background:linear-gradient(135deg,#ffd700 0%,#ffaa00 100%);color:#000;box-shadow:0 2px 10px rgba(255,204,0,0.2);width:100%;height:32px;margin-top:auto;border:none;border-radius:8px;display:flex;align-items:center;justify-content:center;gap:2px;"><span style="font-size:13px;font-weight:900;margin-top:1px;">${displayPrice}</span><i class="fa-solid fa-coins" style="font-size:11px;color:#000!important;"></i></button>`;

            el.innerHTML = `<div style="${innerWrapStyle}"><div class="item-title" style="position:absolute;top:4px;left:50%;transform:translateX(-50%);width:max-content;font-size:11px;font-weight:600;color:#fff;text-align:center;white-space:nowrap;z-index:10;">${formatItemName(cleanName)}</div><div class="item-image-wrapper" onclick="openCaseContents(event,'${safeName}')" style="width:100%;padding-top:100%;position:relative;background:transparent;cursor:pointer;"><img src="${safeImg}" class="item-image loaded" style="position:absolute;top:10%;left:10%;width:80%;height:80%;object-fit:contain;transition:opacity 0.3s;"></div><div class="item-info" style="padding:10px;display:flex;flex-direction:column;flex-grow:1;gap:4px;text-align:center;z-index:8;"><div class="item-meta" style="display:flex;flex-direction:column;align-items:center;gap:2px;font-size:10px;margin-bottom:6px;"><div class="item-stock" style="color:#8E8E93;">${stockText}</div></div>${btnHtml}</div></div>`;
        }
        fragment.appendChild(el);
    });

    const on = window.isSmartFilterActive;
    const col = on ? '#34c759' : '#8e8e93';
    const topControls = document.createElement('div');
    topControls.style.cssText = 'grid-column:1/-1;display:flex;flex-direction:column;gap:0;margin:-10px 0 4px 0;';

    const catsNavHtml = (renderedSections.length > 1 || (freeHdr && renderedSections.length === 1))
        ? `<div style="display:flex;align-items:center;justify-content:center;gap:12px;margin:12px 0 6px 0;">
                <div style="flex-grow:1;height:1px;background:linear-gradient(to right,transparent,rgba(255,255,255,0.15));"></div>
                <span style="font-size:10px;font-weight:800;color:#8e8e93;text-transform:uppercase;letter-spacing:1.2px;">Категории</span>
                <div style="flex-grow:1;height:1px;background:linear-gradient(to left,transparent,rgba(255,255,255,0.15));"></div>
           </div>
           <div id="shop-cat-nav" style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px;width:100%;">
            ${renderedSections.map((s, idx) => {
                const spanFull = renderedSections.length % 2 === 1 && idx === renderedSections.length - 1 ? 'grid-column:1/-1;' : '';
                return `<button type="button" onclick="scrollToShopCategory('${s.id}')" style="${spanFull}padding:5px 8px;border-radius:8px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);color:#d4d4d8;font-size:8px;font-weight:800;text-transform:uppercase;letter-spacing:0.35px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:center;">${s.title}</button>`;
            }).join('')}
           </div>`
        : '';

    topControls.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;width:100%;">
            <div onclick="openCouponModal()" style="display:flex;align-items:center;gap:5px;cursor:pointer;">
                <i class="fa-solid fa-ticket-simple" style="color:#ffd700;font-size:11px;filter:drop-shadow(0 0 5px rgba(255,215,0,0.4));"></i>
                <span style="font-size:8px;font-weight:900;color:#fff;text-transform:uppercase;letter-spacing:0.5px;">Активировать купон</span>
            </div>
            <div id="smart-filter-btn" onclick="toggleSmartFilter()" style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                <div style="display:flex;align-items:center;gap:4px;">
                    <i class="fa-solid fa-wallet" id="smart-filter-icon" style="color:${col};font-size:10px;transition:0.3s;"></i>
                    <span id="smart-filter-text" style="font-size:8px;font-weight:800;color:${col};text-transform:uppercase;letter-spacing:0.5px;transition:0.3s;">Доступные кейсы</span>
                </div>
                <div id="smart-filter-switch" style="width:24px;height:14px;background:${on ? '#34c759' : 'rgba(255,255,255,0.1)'};border-radius:10px;position:relative;transition:0.3s;">
                    <div class="switch-circle" style="width:10px;height:10px;background:${on ? '#fff' : '#8e8e93'};border-radius:50%;position:absolute;top:2px;left:${on ? '12px' : '2px'};transition:0.3s cubic-bezier(0.25,1,0.5,1);"></div>
                </div>
            </div>
        </div>
        ${catsNavHtml}
    `;

    container.appendChild(topControls);
    container.appendChild(fragment);
    container.querySelectorAll('.case-top-title').forEach(title => {
        let fs = 10;
        while (title.scrollWidth > title.offsetWidth && fs > 5) { fs -= 0.5; title.style.fontSize = fs + 'px'; }
    });
    preloadIntroSounds(items);
    requestAnimationFrame(updateShopScrollHint);
}

window.scrollToShopCategory = function(secId) {
    const target = document.getElementById(secId);
    if (!target) return;
    window.Telegram?.WebApp?.HapticFeedback?.selectionChanged?.();

    const scroller = document.getElementById('main-content');
    if (scroller && scroller.scrollHeight > scroller.clientHeight + 10) {
        const top = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 16;
        scroller.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    } else {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    const titleEl = target.querySelector('.shop-cat-title');
    if (titleEl) {
        titleEl.style.color = '#fbbf24';
        titleEl.style.textShadow = '0 0 12px rgba(251,191,36,0.55)';
        setTimeout(() => {
            titleEl.style.color = '#8e8e93';
            titleEl.style.textShadow = 'none';
        }, 1200);
    }
};

window.toggleSmartFilter = () => {
    window.isSmartFilterActive = !window.isSmartFilterActive;
    const on = window.isSmartFilterActive;
    const icon = document.getElementById('smart-filter-icon');
    const text = document.getElementById('smart-filter-text');
    const sw = document.getElementById('smart-filter-switch');
    const circle = sw?.querySelector('.switch-circle');
    if (icon) icon.style.color = on ? '#34c759' : '#8e8e93';
    if (text) text.style.color = on ? '#34c759' : '#8e8e93';
    if (sw) sw.style.background = on ? '#34c759' : 'rgba(255,255,255,0.1)';
    if (circle) { circle.style.left = on ? '12px' : '2px'; circle.style.background = on ? '#fff' : '#8e8e93'; }
    window.Telegram?.WebApp?.HapticFeedback?.selectionChanged?.();
    setTimeout(() => {
        if (window.currentCategoryId && itemsCache[window.currentCategoryId]) renderItems(itemsCache[window.currentCategoryId]);
    }, 250);
};

// ================================================================
// ПОДСКАЗКА «СНИЗУ ЕЩЁ КЕЙСЫ» (ЖИВОЙ СЧЁТЧИК + КЭШ)
// ================================================================
const SHOP_SCROLL_HINT_MAX_SESSIONS = 2; // сколько сессий показывать
const SHOP_SCROLL_HINT_DISMISS_PX = 450; // через сколько px скролла прятать (если кейсов очень много)

function ensureShopScrollHintStyles() {
    if (document.getElementById('shop-scroll-hint-style')) return;
    const style = document.createElement('style');
    style.id = 'shop-scroll-hint-style';
    style.textContent = `
        @keyframes hlHintBounce {
            0%, 100% { transform: translateY(0); }
            50% { transform: translateY(2px); }
        }
        #shop-scroll-hint {
            position: fixed;
            right: 12px;
            bottom: calc(env(safe-area-inset-bottom, 16px) + 84px);
            z-index: 9000;
            display: inline-flex;
            align-items: center;
            gap: 4px;
            padding: 4px 8px;
            border-radius: 999px;
            background: rgba(18, 18, 24, 0.84);
            border: 1px solid rgba(251, 191, 36, 0.35);
            box-shadow: 0 4px 12px rgba(0, 0, 0, 0.5), inset 0 1px 0 rgba(255, 255, 255, 0.08);
            backdrop-filter: blur(10px);
            -webkit-backdrop-filter: blur(10px);
            color: #f4f4f5;
            font-size: 8px;
            line-height: 1;
            font-weight: 800;
            letter-spacing: 0.3px;
            text-transform: uppercase;
            cursor: pointer;
            opacity: 0;
            transform: translateY(10px) scale(0.95);
            pointer-events: none;
            transition: opacity 0.25s ease, transform 0.25s cubic-bezier(0.16, 1, 0.3, 1);
            user-select: none;
            -webkit-tap-highlight-color: transparent;
        }
        #shop-scroll-hint.is-visible {
            opacity: 1;
            transform: translateY(0) scale(1);
            pointer-events: auto;
        }
        #shop-scroll-hint:active {
            transform: scale(0.94);
        }
        #shop-scroll-hint .hl-hint-ico {
            color: #fbbf24;
            font-size: 7.5px;
            animation: hlHintBounce 1.6s ease-in-out infinite;
        }
    `;
    document.head.appendChild(style);
}

function isShopScrollHintDismissed() {
    if (AppCache.getRaw('shop_scroll_hint_v3_done', 'session') === 'true') return true;
    const seenSessions = parseInt(AppCache.getRaw('shop_scroll_hint_v3_sessions') || '0', 10) || 0;
    return seenSessions >= SHOP_SCROLL_HINT_MAX_SESSIONS;
}

function dismissShopScrollHint(persist = true) {
    const el = document.getElementById('shop-scroll-hint');
    if (el) el.classList.remove('is-visible');

    if (persist && AppCache.getRaw('shop_scroll_hint_v3_done', 'session') !== 'true') {
        AppCache.setRaw('shop_scroll_hint_v3_done', 'true', 'session');
        const prev = parseInt(AppCache.getRaw('shop_scroll_hint_v3_sessions') || '0', 10) || 0;
        AppCache.setRaw('shop_scroll_hint_v3_sessions', String(prev + 1), 'local');
    }
}

function isShopCurrentlyVisible() {
    const shopSection = document.getElementById('view-shop');
    const isBrowserPc = document.body.classList.contains('browser-mode') && getPlatformType() === 'pc';
    if (isBrowserPc) {
        const dash = document.getElementById('view-dashboard');
        return Boolean(dash && (dash.classList.contains('active') || getComputedStyle(dash).display !== 'none'));
    }
    return Boolean(shopSection && (shopSection.classList.contains('active') || getComputedStyle(shopSection).display !== 'none'));
}

function countHiddenCasesBelow(content) {
    const grid = document.getElementById('shop-grid');
    if (!grid) return 0;

    const contentBottom = content ? content.getBoundingClientRect().bottom : window.innerHeight;
    const viewportBottom = Math.min(contentBottom, window.innerHeight) - 75;
    let hidden = 0;

    grid.querySelectorAll('.shop-item:not(.skeleton)').forEach((card) => {
        const rect = card.getBoundingClientRect();
        if (rect.height > 0 && rect.top >= viewportBottom - 30) {
            hidden++;
        }
    });

    return hidden;
}

function updateShopScrollHint() {
    const content = document.getElementById('main-content');
    let el = document.getElementById('shop-scroll-hint');

    if (!isShopCurrentlyVisible() || isShopScrollHintDismissed()) {
        if (el) el.classList.remove('is-visible');
        return;
    }

    const hiddenCount = countHiddenCasesBelow(content);
    if (hiddenCount <= 0) {
        if (el) el.classList.remove('is-visible');
        return;
    }

    ensureShopScrollHintStyles();
    if (!el) {
        el = document.createElement('button');
        el.id = 'shop-scroll-hint';
        el.type = 'button';
        el.innerHTML = `<span class="hl-hint-text"></span><i class="fa-solid fa-angles-down hl-hint-ico"></i>`;
        el.onclick = () => {
            window.Telegram?.WebApp?.HapticFeedback?.impactOccurred?.('light');
            if (content && content.scrollHeight > content.clientHeight + 10) {
                content.scrollBy({ top: 380, behavior: 'smooth' });
            } else {
                window.scrollBy({ top: 380, behavior: 'smooth' });
            }
        };
        document.body.appendChild(el);
    }

    const labelEl = el.querySelector('.hl-hint-text');
    if (labelEl) {
        const word = declOfNum(hiddenCount, ['кейс', 'кейса', 'кейсов']);
        labelEl.textContent = `Ещё ${hiddenCount} ${word}`;
    }

    requestAnimationFrame(() => el.classList.add('is-visible'));
}

function initShopScrollHint() {
    const content = document.getElementById('main-content');
    if (window._shopScrollHintBound) return;
    window._shopScrollHintBound = true;

    let rafPending = false;
    const onScroll = () => {
        if (rafPending || isShopScrollHintDismissed() || !isShopCurrentlyVisible()) return;
        rafPending = true;
        requestAnimationFrame(() => {
            rafPending = false;
            const scrolledPx = Math.max(content?.scrollTop || 0, window.scrollY || 0);
            const hiddenCount = countHiddenCasesBelow(content);

            if (hiddenCount <= 0 || scrolledPx >= SHOP_SCROLL_HINT_DISMISS_PX) {
                dismissShopScrollHint(true);
            } else {
                updateShopScrollHint();
            }
        });
    };

    content?.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', () => requestAnimationFrame(updateShopScrollHint), { passive: true });
}
// ================================================================
// 14. ОТКРЫТИЕ КЕЙСА, ГАРАНТ И РУЛЕТКА
// ================================================================
window.openInlineTradeLinkModal = function() {
    return new Promise((resolve) => {
        document.getElementById('inline-trade-link-modal')?.remove();
        lockAppScroll();

        const overlay = document.createElement('div');
        overlay.id = 'inline-trade-link-modal';
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(4,4,7,0.88);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);z-index:2147483646;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;opacity:0;transition:opacity 0.2s ease;';

        overlay.innerHTML = `<div style="width:92%;max-width:310px;text-align:center;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Display','Segoe UI',Roboto,sans-serif;">
            <div style="font-size:28px;color:#fbbf24;margin-bottom:8px;filter:drop-shadow(0 0 12px rgba(251,191,36,0.45));">
                <i class="fa-brands fa-steam"></i>
            </div>
            <div style="font-size:15px;font-weight:800;color:#fff;margin-bottom:5px;letter-spacing:-0.2px;">Steam Trade Ссылка</div>
            <div style="font-size:11px;color:#e4e4e7;line-height:1.45;margin-bottom:14px;">Укажите ссылку для обмена. По ней мы сможем отправлять вам предметы.</div>

            <input type="url" id="inline-trade-link-input" placeholder="https://steamcommunity.com/tradeoffer/new/..." autocomplete="off" spellcheck="false" style="width:100%;margin-bottom:6px;font-size:11px;padding:12px 10px;background:rgba(0,0,0,0.55);border:1px solid rgba(255,255,255,0.18);border-radius:10px;color:#fff;outline:none;font-family:monospace;box-sizing:border-box;transition:border-color 0.2s;">
            <div id="inline-trade-link-err" style="display:none;font-size:10px;color:#ff453a;font-weight:600;margin-bottom:8px;line-height:1.3;"></div>

            <div style="display:flex;justify-content:center;margin:6px 0 16px;">
                <button type="button" id="inline-trade-steam-btn" style="background:rgba(102,192,244,0.1);border:1px solid rgba(102,192,244,0.3);color:#66c0f4;font-size:10px;font-weight:700;border-radius:7px;padding:6px 12px;cursor:pointer;display:inline-flex;align-items:center;gap:5px;">
                    <i class="fa-solid fa-arrow-up-right-from-square"></i> Узнать свою ссылку
                </button>
            </div>

            <div style="display:flex;gap:8px;">
                <button type="button" id="inline-trade-cancel-btn" style="flex:1;padding:10px 12px;border-radius:10px;background:rgba(255,255,255,0.1);border:1px solid rgba(255,255,255,0.18);color:#fff;font-size:11px;font-weight:600;cursor:pointer;">Отмена</button>
                <button type="button" id="inline-trade-save-btn" style="flex:1;padding:10px 12px;border-radius:10px;background:linear-gradient(135deg,rgba(139,92,246,0.62) 0%,rgba(109,40,217,0.48) 100%);border:1px solid rgba(216,180,254,0.58);box-shadow:0 4px 14px rgba(124,58,237,0.35);color:#fff;font-size:11px;font-weight:700;cursor:pointer;">Сохранить</button>
            </div>
        </div>`;

        document.body.appendChild(overlay);
        requestAnimationFrame(() => { overlay.style.opacity = '1'; });

        const input = overlay.querySelector('#inline-trade-link-input');
        const errEl = overlay.querySelector('#inline-trade-link-err');
        const saveBtn = overlay.querySelector('#inline-trade-save-btn');
        const cancelBtn = overlay.querySelector('#inline-trade-cancel-btn');
        let resolved = false;

        const close = (result) => {
            if (resolved) return;
            resolved = true;
            overlay.style.opacity = '0';
            setTimeout(() => {
                overlay.remove();
                unlockAppScroll();
                resolve(result);
            }, 200);
        };

        const showErr = (text) => {
            input.style.borderColor = '#ff453a';
            errEl.textContent = text;
            errEl.style.display = 'block';
            window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('error');
        };

        input.addEventListener('input', () => {
            let val = input.value.trim();
            if (val.includes('https://') && !val.startsWith('https://')) {
                val = val.slice(val.indexOf('https://'));
                input.value = val;
            }
            input.style.borderColor = 'rgba(255,255,255,0.18)';
            errEl.style.display = 'none';
        });

        overlay.querySelector('#inline-trade-steam-btn').onclick = () => {
            const url = 'https://steamcommunity.com/id/me/tradeoffers/privacy#trade_offer_access_url';
            if (window.Telegram?.WebApp?.openLink) Telegram.WebApp.openLink(url);
            else window.open(url, '_blank');
        };

        cancelBtn.onclick = () => close(false);
        overlay.onclick = (e) => { if (e.target === overlay) close(false); };

        saveBtn.onclick = async () => {
            const val = input.value.trim();
            if (!val.startsWith('https://steamcommunity.com/tradeoffer/new') || !val.includes('partner=') || !val.includes('token=')) {
                return showErr('Неверный формат ссылки. Нужна ссылка с partner= и token=');
            }

            saveBtn.disabled = true;
            cancelBtn.disabled = true;
            saveBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';

            try {
                await makeApiRequest('/api/v1/user/trade_link/save', { trade_link: val }, 'POST', true);
                window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('success');

                if (userData) userData.trade_link = val;
                const boot = AppCache.getBootstrap();
                if (boot?.user) {
                    boot.user.trade_link = val;
                    AppCache.setJSON('cache_bootstrap', boot, 'session_bootstrap');
                }

                saveBtn.style.background = 'linear-gradient(135deg,#34c759,#16a34a)';
                saveBtn.style.borderColor = 'rgba(74,222,128,0.6)';
                saveBtn.innerHTML = '<i class="fa-solid fa-check"></i> Готово';
                setTimeout(() => close(true), 450);
            } catch (e) {
                if (e.message === 'Security Block') {
                    close(false);
                    return;
                }
                showErr(e.message || 'Не удалось сохранить ссылку');
                saveBtn.disabled = false;
                cancelBtn.disabled = false;
                saveBtn.textContent = 'Сохранить';
            }
        };
    });
};

async function validateUserTradeLink() {
    if (userData?.trade_link?.includes('partner=') && userData.trade_link.includes('token=')) return true;
    const loader = document.getElementById('purchase-loader');
    if (loader) { loader.querySelector('.loader-text').innerText = 'Проверка страницы...'; loader.classList.add('active'); }
    let tLink = '';
    try {
        const res = await makeApiRequest('/api/v1/user/me', {}, 'POST', true);
        tLink = res?.trade_link || '';
        if (tLink && userData) userData.trade_link = tLink;
    } catch {
        return false;
    } finally {
        loader?.classList.remove('active');
    }
    if (!tLink.includes('partner=') || !tLink.includes('token=')) {
        return await window.openInlineTradeLinkModal();
    }
    return true;
}

window.showGuaranteeInfo = () => {
    window.showTrustTooltip?.('Система Гаранта', `<div style="text-align:left;font-size:12px;color:#ccc;line-height:1.5;"><b style="color:#ffd700;">Что такое Гарант?</b><br>Каждое открытие кейса заполняет шкалу удачи. Когда шкала достигает максимума, система <b>гарантированно</b> выдает предмет, который стоит дороже самого кейса!<br><br><b style="color:#ff3b30;">Важно:</b><br>- Чем дороже кейс, тем больше открытий нужно для гаранта (от 5 до 10).<br>- Если Траст-фактор в красной зоне (ниже 30), гарант <b>отключается</b>.</div>`);
};

window.triggerAdminErrorTest = function(type) {
    window.Telegram?.WebApp?.HapticFeedback?.selectionChanged?.();
    switch (type) {
        case 'bot_auth':
            window.hasShownBotAuthWarning = false;
            window.showBotAuthWarning();
            break;
        case 'trade_link':
            window.openInlineTradeLinkModal?.();
            break;
        case 'activity_lock':
            window.hasShownActivityWall = false;
            window.showActivityWallModal(14, 50);
            break;
        case 'trust_limit':
            window.showTrustLimitModal();
            break;
        case 'global_limit':
            window.showBudgetLimitModal('Дневной бюджет открытий исчерпан. Попробуйте позже!');
            break;
        case 'dup_trade':
            window.showSecurityBlock('Эта Трейд-ссылка уже используется другим игроком! Мы удалили её. Укажите правильную ссылку ниже.');
            break;
        case 'cooldown':
            window.showCaseErrorModal('Слишком быстро', 'Подожди пару секунд перед следующим открытием.', '#fbbf24', 'fa-solid fa-hourglass-half');
            break;
        case 'generic':
            window.showCaseErrorModal('Не удалось открыть кейс', 'Вы уже использовали этот код или лимит активаций исчерпан.', '#ff453a', 'fa-solid fa-ticket-simple');
            break;
    }
};

window.openCase = async function(id, price, name, imageUrl, currency = 'coins', skipUpgradeChoice = false) {
    if (document.body.classList.contains('browser-mode') && !AppCache.getRaw('tg_web_auth_token')) {
        return typeof window.showWebAuthModal === 'function' ? window.showWebAuthModal() : customAlert('Авторизуйтесь через Telegram!');
    }

    const availableCoupons = getAvailableCouponsForCase(name);
    const isFreeOpen = availableCoupons.length > 0;
    if (currency === 'coins' && !window.coinsPurchasesEnabled && !isFreeOpen) {
        return customAlert('🛠 Покупки за монеты в данный момент отключены!');
    }
    if (!(await validateUserTradeLink())) return;

    const score = userData.trust_score !== undefined ? parseFloat(userData.trust_score) : 30.0;
    const trustMultiplier = score < 30 ? 3 : (score >= 70 ? 1 : 2);
    const displayPrice = price * trustMultiplier;
    const activeCouponObj = isFreeOpen ? availableCoupons[0] : null;
    const activeCoupon = isFreeOpen ? ((typeof activeCouponObj === 'object' && activeCouponObj?.code) ? activeCouponObj.code : 'FREE_BY_ID') : null;

    if (!skipUpgradeChoice && !window.activeCaseUpgrade && typeof getUpgradeRuleForCase === 'function') {
        const upgradeRule = getUpgradeRuleForCase(name);
        if (upgradeRule?.enabled && upgradeRule.target_case_tag) {
            return openCaseUpgradeChoiceModal({
                id, price, displayPrice, name, imageUrl, currency,
                isFreeOpen, activeCoupon, activeCouponObj, rule: upgradeRule
            });
        }
    }

    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.85);z-index:9999;display:flex;align-items:center;justify-content:center;backdrop-filter:blur(15px);opacity:0;transition:opacity 0.3s;';
    const currencyIcon = currency === 'coins' ? '<i class="fa-solid fa-coins" style="color:#ffd700;"></i>' : '🎟️';
    const cleanName = (name || '').replace(/^(Кейс|Case)\s*\|\s*/i, '').trim();

    let priceBlockHtml = '';
    if (isFreeOpen) {
        priceBlockHtml = `<div style="margin-bottom:15px;"><div style="font-size:22px;font-weight:900;color:#4ade80;text-transform:uppercase;text-shadow:0 0 10px rgba(74,222,128,0.4);">Бесплатно</div><div style="font-size:9px;color:#aaa;text-transform:uppercase;margin-top:2px;">Купон применен</div></div>`;
    } else if (score >= 30) {
        priceBlockHtml = `<div style="margin-bottom:15px;display:flex;align-items:center;justify-content:center;gap:6px;font-size:24px;font-weight:900;color:#fff;text-shadow:0 0 10px rgba(255,215,0,0.5);">${displayPrice} <span style="font-size:18px;">${currencyIcon}</span></div>`;
    } else {
        priceBlockHtml = `<div style="margin-bottom:12px;display:flex;align-items:center;justify-content:center;gap:14px;background:rgba(0,0,0,0.4);padding:10px 16px;border-radius:12px;border:1px solid rgba(255,255,255,0.05);"><div style="text-align:right;"><div style="font-size:18px;font-weight:900;color:#ff3b30;display:flex;align-items:center;justify-content:flex-end;gap:4px;">${displayPrice} <span style="font-size:14px;">${currencyIcon}</span></div><div style="font-size:9px;color:#aaa;font-weight:700;text-transform:uppercase;">С наценкой</div></div><div style="width:1px;height:24px;background:rgba(255,255,255,0.1);"></div><div style="text-align:center;"><div style="font-size:14px;font-weight:800;color:#8e8e93;display:flex;align-items:center;gap:4px;">${price} <span style="font-size:10px;">${currencyIcon}</span></div><div style="font-size:9px;color:#666;font-weight:700;text-transform:uppercase;">БЕЗ НАЦЕНКИ</div></div></div><div style="font-size:10px;font-weight:600;color:#ff9500;line-height:1.3;margin-bottom:16px;max-width:250px;text-align:center;"><i class="fa-solid fa-circle-exclamation"></i> Траст понижен. Подними его, чтобы убрать наценку и включить гарант. <b style="display:block;margin-top:6px;color:#fff;text-decoration:underline;cursor:pointer;" onclick="openTrustModal()">Подробнее</b></div>`;
    }

    const needsTimer = !isFreeOpen && trustMultiplier > 1;
    const trueBasePrice = currency === 'tickets' ? price / 2 : price;
    const targetLacky = trueBasePrice >= 250 ? 10 : (trueBasePrice >= 100 ? 7 : 5);
    let statsBlockHTML = '';
    let isGuaranteeActive = false;

    if (!isFreeOpen) {
        let gContent = '';
        if (score < 30) {
            gContent = `<div style="display:flex;flex-direction:column;align-items:center;padding:4px 0;"><span style="font-size:10px;color:#888;font-weight:700;text-transform:uppercase;">Система гаранта</span><span style="font-size:13px;color:#ff3b30;font-weight:900;text-transform:uppercase;margin-top:2px;">Отключена</span></div>`;
        } else {
            const curLacky = parseInt(userData.case_counters?.[name], 10) || 0;
            const nextLacky = (curLacky + 1 > targetLacky) ? 1 : curLacky + 1;
            const leftCount = targetLacky - nextLacky;
            if (leftCount === 0) {
                isGuaranteeActive = true;
                gContent = `<div style="display:flex;flex-direction:column;align-items:center;padding:4px 0;animation:statusPulse 2s infinite;"><span style="font-size:13px;color:#FFD700;font-weight:900;text-transform:uppercase;text-shadow:0 0 10px rgba(255,215,0,0.6);">🔥 Гарант активен 🔥</span><span style="font-size:9px;color:#fff;font-weight:600;opacity:0.8;margin-top:3px;">Дроп равен или дороже кейса!</span></div>`;
            } else {
                gContent = `<div style="display:flex;flex-direction:column;align-items:center;line-height:1.2;padding:4px 0;"><span style="font-size:10px;color:#aaa;font-weight:600;text-transform:uppercase;">До гарантированного дропа</span><div style="font-size:13px;color:#fff;font-weight:800;margin-top:5px;">осталось <b style="color:#FFD700;font-size:15px;margin:0 2px;">${leftCount}</b> <span style="color:#ccc;font-size:11px;">${declOfNum(leftCount, ['кейс', 'кейса', 'кейсов'])}</span></div></div>`;
            }
        }
        statsBlockHTML = `<div style="margin-bottom:16px;background:rgba(0,0,0,0.4);border-radius:12px;border:1px solid rgba(255,255,255,0.05);position:relative;width:100%;padding:8px 0;">${gContent}<i class="fa-solid fa-circle-question" onclick="showGuaranteeInfo()" style="position:absolute;right:14px;top:50%;transform:translateY(-50%);color:#8e8e93;font-size:15px;cursor:pointer;"></i></div>`;
    }

    if (isGuaranteeActive) overlay.style.boxShadow = 'inset 0 0 60px rgba(0,0,0,0.8)';
    const premiumAnim = isGuaranteeActive ? `<style>@keyframes premiumPulseBtn{0%,100%{box-shadow:0 0 15px rgba(255,170,0,0.4);transform:scale(1)}50%{box-shadow:0 0 35px rgba(255,170,0,0.8);transform:scale(1.03)}}@keyframes goldShine{0%{background-position:-200% center}100%{background-position:200% center}}</style>` : '';

    const adminErrRowHtml = userData?.is_admin ? `
        <div style="margin-top:18px;display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:3px 5px;font-size:8.5px;font-weight:600;color:#52525b;opacity:0.45;line-height:1.4;max-width:100%;">
            <span style="text-transform:uppercase;letter-spacing:0.3px;">test:</span>
            <span onclick="triggerAdminErrorTest('bot_auth')" style="cursor:pointer;">Бот</span><span style="opacity:0.4;">|</span>
            <span onclick="triggerAdminErrorTest('trade_link')" style="cursor:pointer;">Трейд</span><span style="opacity:0.4;">|</span>
            <span onclick="triggerAdminErrorTest('activity_lock')" style="cursor:pointer;">Актив</span><span style="opacity:0.4;">|</span>
            <span onclick="triggerAdminErrorTest('trust_limit')" style="cursor:pointer;">Лимит</span><span style="opacity:0.4;">|</span>
            <span onclick="triggerAdminErrorTest('global_limit')" style="cursor:pointer;">Бюджет</span><span style="opacity:0.4;">|</span>
            <span onclick="triggerAdminErrorTest('dup_trade')" style="cursor:pointer;">Дубль</span><span style="opacity:0.4;">|</span>
            <span onclick="triggerAdminErrorTest('cooldown')" style="cursor:pointer;">429</span><span style="opacity:0.4;">|</span>
            <span onclick="triggerAdminErrorTest('generic')" style="cursor:pointer;">Купон</span>
        </div>` : '';

    overlay.innerHTML = `${premiumAnim}<div style="width:100%;max-width:320px;display:flex;flex-direction:column;align-items:center;text-align:center;padding:20px;box-sizing:border-box;">
        <img src="${imageUrl}" style="width:140px;height:140px;object-fit:contain;margin-bottom:16px;filter:drop-shadow(0 10px 20px rgba(0,0,0,0.6));">
        <div style="font-size:20px;font-weight:900;text-transform:uppercase;margin-bottom:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;${isGuaranteeActive ? 'background:linear-gradient(to right,#FFD700,#ffaa00,#FFD700);background-size:200% auto;color:transparent;-webkit-background-clip:text;animation:goldShine 3s linear infinite;' : 'color:#fff;'}">${escapeHTML(cleanName)}</div>
        ${priceBlockHtml}${statsBlockHTML}
        <div style="display:flex;gap:10px;width:100%;">
            <button id="case-cancel-btn" style="flex:1;background:rgba(255,255,255,0.08);color:#fff;border:1px solid rgba(255,255,255,0.15);border-radius:14px;padding:14px;font-size:13px;font-weight:800;cursor:pointer;text-transform:uppercase;">Отмена</button>
            <button id="case-confirm-btn" ${needsTimer ? 'disabled' : ''} style="flex:1;background:${needsTimer ? '#3a3a3c' : (isGuaranteeActive ? 'linear-gradient(to bottom,#ffdb4d,#ff9500)' : '#ffcc00')};color:${needsTimer ? '#888' : '#000'};border:none;border-radius:14px;padding:14px;font-size:13px;font-weight:900;cursor:${needsTimer ? 'not-allowed' : 'pointer'};text-transform:uppercase;display:flex;justify-content:center;align-items:center;gap:6px;${isGuaranteeActive && !needsTimer ? 'animation:premiumPulseBtn 2.5s infinite;' : ''}">${isGuaranteeActive && !needsTimer ? '<i class="fa-solid fa-crown" style="font-size:15px;"></i> ' : ''}ОТКРЫТЬ ${needsTimer ? '<span id="case-timer-span" style="background:rgba(0,0,0,0.3);padding:2px 6px;border-radius:6px;font-size:10px;color:#fff;">3</span>' : ''}</button>
        </div>
        ${adminErrRowHtml}
    </div>`;
    document.body.appendChild(overlay);
    requestAnimationFrame(() => { overlay.style.opacity = '1'; });

    const confirmBtn = overlay.querySelector('#case-confirm-btn');
    const timerSpan = overlay.querySelector('#case-timer-span');
    let timerInt = null;
    if (needsTimer && timerSpan) {
        let left = 3;
        timerInt = setInterval(() => {
            if (--left > 0) timerSpan.innerText = left;
            else {
                clearInterval(timerInt);
                timerSpan.style.display = 'none';
                confirmBtn.disabled = false;
                Object.assign(confirmBtn.style, { cursor: 'pointer', background: '#ffcc00', color: '#000', boxShadow: '0 0 15px rgba(255,204,0,0.4)' });
            }
        }, 1000);
    }

    const closeDialog = () => {
        if (timerInt) clearInterval(timerInt);
        if (confirmBtn) confirmBtn.disabled = true;
        overlay.style.pointerEvents = 'none';
        overlay.style.opacity = '0';
        setTimeout(() => overlay.remove(), 300);
    };
    overlay.querySelector('#case-cancel-btn').onclick = closeDialog;

    confirmBtn.onclick = async () => {
        if (window._caseOpenLock) return;
        window._caseOpenLock = true;
        SoundFX.unlock();
        closeDialog();

        const loader = document.getElementById('purchase-loader');
        if (loader) { loader.querySelector('.loader-text').innerText = 'Крутим барабан...'; loader.classList.add('active'); }

        if (!activeCoupon) {
            const balEl = currency === 'coins' ? document.getElementById('user-balance') : document.getElementById('ticketStats');
            if (balEl) {
                const curBal = parseFloat(balEl.textContent.replace(/[\s\u202f\u00a0]/g, '').replace(',', '.')) || 0;
                if (curBal < displayPrice) {
                    window._caseOpenLock = false;
                    loader?.classList.remove('active');
                    return customAlert(`Недостаточно средств! Цена для вас: ${displayPrice}`);
                }
                const nextBal = curBal - displayPrice;
                balEl.textContent = nextBal % 1 === 0 ? nextBal.toLocaleString('ru-RU') : nextBal.toFixed(2).replace('.', ',');
            }
        }

        try {
            const buyPayload = { item_id: id, price, title: name, image_url: imageUrl, currency };
            if (activeCoupon) buyPayload.coupon_code = activeCoupon;

            const [contentsResp, resData] = await Promise.all([
                makeApiRequest(`/api/v1/shop/case_contents?case_name=${encodeURIComponent(name)}`, {}, 'GET', true).catch(() => []),
                makeApiRequest('/api/v1/shop/buy', buyPayload, 'POST', true)
            ]);

            let oldLacky = 0;
            if (resData?.lacky !== undefined) {
                userData.case_counters = userData.case_counters || {};
                oldLacky = userData.case_counters[name] || 0;
                userData.case_counters[name] = parseInt(resData.lacky, 10);
                const boot = AppCache.getBootstrap();
                if (boot?.user) {
                    boot.user.case_counters = userData.case_counters;
                    AppCache.setJSON('cache_bootstrap', boot, 'session_bootstrap');
                }
            }

            const pool = (Array.isArray(contentsResp) && contentsResp.length) ? contentsResp : [{ name: 'Mystery Item', image_url: imageUrl, rarity: 'common' }];
            const winner = resData.winner || { name: 'Ошибка', image_url: imageUrl, rarity: 'common' };

            await preloadRouletteSkins(pool, winner, loader?.querySelector('.loader-text'));

            const strip = Array.from({ length: 80 }, () => pool[Math.floor(Math.random() * pool.length)]);
            strip[60] = winner;

            launchRoulette(strip, winner, resData.messages || [], resData.lacky, name, resData.max_lacky || targetLacky, isFreeOpen, oldLacky);

            if (isFreeOpen) {
                const idx = window.activeFreeCases.findIndex(c => {
                    if (activeCouponObj && c === activeCouponObj) return true;
                    if (c && typeof c === 'object') {
                        return (activeCoupon && activeCoupon !== 'FREE_BY_ID' && c.code === activeCoupon)
                            || (c.target_case_name || '').trim().toLowerCase() === (name || '').trim().toLowerCase();
                    }
                    return typeof c === 'string' && c.trim().toLowerCase() === (name || '').trim().toLowerCase();
                });
                if (idx > -1) window.activeFreeCases.splice(idx, 1);
                resetCasesCache();
                window._needsShopRerenderAfterRoulette = true;
            }
        } catch (err) {
            if (typeof checkBalance === 'function') checkBalance(true, true);
            const locks = ['Activity Lock', 'Trust Lock', 'Global Lock', 'Security Block', 'USER_BANNED', 'Bot Auth Required'];
            if (!locks.includes(err.message)) {
                if (err.message === 'Cooldown active') {
                    window.showCaseErrorModal('Слишком быстро', 'Подожди пару секунд перед следующим открытием.', '#fbbf24', 'fa-solid fa-hourglass-half');
                } else {
                    window.showCaseErrorModal('Не удалось открыть кейс', err.message, '#ff453a', 'fa-solid fa-circle-exclamation');
                }
                if (isFreeOpen) syncMyPromos();
            }
        } finally {
            window._caseOpenLock = false;
            loader?.classList.remove('active');
        }
    };
};

async function preloadRouletteSkins(pool, winner, loaderTextEl) {
    const urls = Array.from(new Set(
        [...(pool || []), winner]
            .map(i => formatInspectImgUrl(i?.image_url))
            .filter(Boolean)
    ));
    if (!urls.length) return;
    if (loaderTextEl) loaderTextEl.innerText = `Загрузка скинов (0/${urls.length})...`;
    await preloadImages(urls, {
        timeoutMs: 4000,
        referrerPolicy: 'no-referrer',
        onProgress: (done, total) => {
            if (loaderTextEl) loaderTextEl.innerText = `Загрузка скинов (${done}/${total})...`;
        }
    });
}

function launchRoulette(items, winner, extraMessages, lacky, rawCaseName, maxLacky = 5, isFreeOpen = false, oldLacky = 0) {
    const modal = document.getElementById('r-modal');
    const area = document.getElementById('r-area');
    const track = document.getElementById('r-track');
    const winScreen = document.getElementById('r-win');
    const bottomProgress = document.getElementById('r-bottom-progress');
    document.getElementById('r-case-name').innerText = (rawCaseName || '').replace(/^(Кейс|Case)\s*\|\s*/i, '').trim();

    const score = userData.trust_score !== undefined ? parseFloat(userData.trust_score) : 30.0;
    if (isFreeOpen) {
        bottomProgress.style.display = 'none';
    } else if (score < 30) {
        Object.assign(bottomProgress.style, { display: 'flex', width: '100%', justifyContent: 'center' });
        bottomProgress.innerHTML = `<div style="width:100%;display:flex;flex-direction:column;align-items:center;gap:8px;"><div style="color:#ff3b30;font-size:10px;font-weight:800;text-transform:uppercase;">🚫 Гарант недоступен 🚫</div><div style="width:60%;height:6px;background:rgba(255,59,48,0.2);border-radius:4px;"></div></div>`;
    } else {
        const curLacky = lacky || 0;
        const percent = Math.min((curLacky / maxLacky) * 100, 100);
        const leftCount = maxLacky - curLacky;
        Object.assign(bottomProgress.style, { display: 'flex', width: '100%', justifyContent: 'center' });

        if (curLacky >= maxLacky) {
            bottomProgress.innerHTML = `<style>@keyframes premiumGlow{0%,100%{box-shadow:0 0 10px rgba(255,215,0,0.2)}50%{box-shadow:0 0 25px rgba(255,215,0,0.6)}}@keyframes goldShimmer{0%{background-position:-200% center}100%{background-position:200% center}}</style><div style="width:100%;display:flex;flex-direction:column;align-items:center;gap:8px;"><div style="color:#ffcc00;font-size:11px;font-weight:900;text-transform:uppercase;letter-spacing:1px;text-shadow:0 0 15px rgba(255,204,0,0.8);">ГАРАНТ АКТИВЕН</div><div style="width:60%;height:6px;background:rgba(255,255,255,0.1);border-radius:4px;overflow:hidden;animation:premiumGlow 2.5s ease-in-out infinite;"><div style="width:100%;height:100%;background:linear-gradient(90deg,#a67c00 0%,#ffdf00 25%,#fff 50%,#ffdf00 75%,#a67c00 100%);background-size:200% auto;animation:goldShimmer 3s linear infinite;"></div></div></div>`;
            if (modal) {
                modal.dataset.origBg = modal.style.background || '';
                modal.style.background = 'radial-gradient(circle at center,rgba(255,215,0,0.15) 0%,rgba(0,0,0,0.9) 60%)';
            }
        } else {
            bottomProgress.innerHTML = `<div style="width:100%;display:flex;flex-direction:column;align-items:center;gap:8px;"><div style="color:#aaa;font-size:10px;font-weight:600;text-transform:uppercase;">Осталось <span style="color:#fff;font-weight:800;">${leftCount}</span> ${declOfNum(leftCount, ['открытие', 'открытия', 'открытий'])}</div><div style="width:60%;height:6px;background:rgba(255,255,255,0.1);border-radius:4px;overflow:hidden;"><div style="width:${percent}%;height:100%;background:linear-gradient(90deg,#ff9500,#ffd700);border-radius:4px;transition:width 0.5s ease-out;"></div></div></div>`;
        }
    }

    document.getElementById('r-top-header').style.display = 'flex';
    track.style.transition = 'none'; track.style.transform = 'translateX(0)';
    area.style.display = 'block'; winScreen.style.display = 'none'; modal.style.display = 'flex';

    track.innerHTML = items.map(item => {
        const r = (item.rarity || 'common').toLowerCase();
        const rClass = r.includes('gold') ? 'r-gold' : r.includes('red') || r.includes('ancient') ? 'r-red' : r.includes('pink') || r.includes('legendary') ? 'r-pink' : r.includes('purple') || r.includes('mythical') ? 'r-purple' : r.includes('blue') || r.includes('rare') ? 'r-blue' : 'r-common';
        return `<div class="r-card ${rClass}"><img src="${formatInspectImgUrl(item.image_url)}" referrerpolicy="no-referrer"><div class="r-card-name">${escapeHTML((item.name || '').split('|').pop().trim())}</div></div>`;
    }).join('');

    if (window._rouletteSoundRaf) cancelAnimationFrame(window._rouletteSoundRaf);
    if (window._rouletteWinTimer) clearTimeout(window._rouletteWinTimer);

    setTimeout(() => {
        const ANIM_MS = 11000;
        const CARD_STEP = 148;
        const finalPos = -((60 * CARD_STEP) + 74 - (window.innerWidth / 2) + ((Math.random() * 100) - 50));
        const haptic = window.Telegram?.WebApp?.HapticFeedback;

        SoundFX.rouletteStart();
        haptic?.impactOccurred?.('medium');

        track.style.transition = `transform ${ANIM_MS}ms cubic-bezier(0.15,0,0.05,1)`;
        track.style.transform = `translateX(${finalPos}px)`;

        const startTs = performance.now();
        const centerX = window.innerWidth / 2;
        let lastCardIdx = -1;
        let prevX = 0;
        let prevTs = startTs;
        let lastTickMs = 0;

        const getTrackX = () => {
            const tr = getComputedStyle(track).transform;
            if (!tr || tr === 'none') return 0;
            try {
                return new DOMMatrixReadOnly(tr).m41;
            } catch {
                const m = tr.match(/matrix\(([^)]+)\)/);
                return m ? (parseFloat(m[1].split(',')[4]) || 0) : 0;
            }
        };

        const syncSpinSound = (now) => {
            if (modal.style.display === 'none') return;
            const elapsed = now - startTs;
            const x = getTrackX();
            const dt = Math.max(1, now - prevTs);
            const speedPxPerMs = Math.abs(x - prevX) / dt;
            const speed01 = Math.min(1, speedPxPerMs / 2.6);

            const cardIdx = Math.floor((centerX - x) / CARD_STEP);
            if (cardIdx !== lastCardIdx && cardIdx >= 0 && elapsed < ANIM_MS - 120) {
                lastCardIdx = cardIdx;
                // Защита от каши на пике скорости (не чаще 1 тика в 34 мс)
                if (now - lastTickMs >= 34) {
                    lastTickMs = now;
                    SoundFX.rouletteTick(speed01, items[cardIdx]?.rarity);
                    haptic?.selectionChanged?.();
                }
            }

            prevX = x;
            prevTs = now;
            if (elapsed < ANIM_MS) {
                window._rouletteSoundRaf = requestAnimationFrame(syncSpinSound);
            }
        };
        window._rouletteSoundRaf = requestAnimationFrame(syncSpinSound);

        window._rouletteWinTimer = setTimeout(() => {
            cancelAnimationFrame(window._rouletteSoundRaf);
            SoundFX.rouletteWin(winner.rarity);
            haptic?.impactOccurred?.('heavy');
            setTimeout(() => haptic?.notificationOccurred?.('success'), 800);
            area.style.display = 'none';
            const isNoCond = /sticker|наклейка|graffiti|граффити|patch|нашивка|charm|брелок|pin|значок/i.test(winner.name || '');
            const condHtml = isNoCond ? '' : `<div style="font-size:11px;color:#8e8e93;margin-bottom:2px;text-align:center;">${escapeHTML(formatCaseSkinWearRu(winner.condition || 'FN', winner.name))}</div>`;
            const winPrice = winner.price_rub || winner.price || 0;

winScreen.innerHTML = `<h2 style="color:#ffcc00;margin-bottom:10px;text-transform:uppercase;text-shadow:0 0 20px rgba(255,215,0,0.5);">ВЫПАЛО!</h2><img src="${formatInspectImgUrl(winner.image_url)}" class="win-img" referrerpolicy="no-referrer"><h3 style="color:#fff;margin-top:15px;margin-bottom:2px;font-weight:700;">${escapeHTML((winner.name || '').split('|').pop().trim())}</h3>${condHtml}<div style="font-size:12px;color:#cbd5e0;font-weight:500;margin-bottom:20px;text-align:center;">${winPrice} <i class="fa-solid fa-coins" style="color:#ffd700;font-size:10px;"></i></div><button class="action-btn btn-buy" style="width:220px;height:48px;font-size:14px;margin-bottom:10px;" onclick="claimItem(${winner.id})">ЗАБРАТЬ В STEAM</button><button class="action-btn" style="background:linear-gradient(135deg,#6a11cb,#2575fc);color:#fff;width:220px;height:44px;margin-bottom:15px;" onclick="sellForTickets(${winner.id},${winner.price || 0})">ПРОДАТЬ ЗА ${winner.price || 0} 🎟️</button><button class="action-btn btn-secondary-action" style="width:220px;" onclick="closeRoulette()">Закрыть</button>`;            winScreen.style.display = 'flex';
        }, ANIM_MS);
    }, 100);
}

window.closeRoulette = function() {
    if (window._rouletteSoundRaf) {
        cancelAnimationFrame(window._rouletteSoundRaf);
        window._rouletteSoundRaf = null;
    }
    if (window._rouletteWinTimer) {
        clearTimeout(window._rouletteWinTimer);
        window._rouletteWinTimer = null;
    }
    const rModal = document.getElementById('r-modal');
    if (rModal) {
        if (rModal.dataset.origBg !== undefined) rModal.style.background = rModal.dataset.origBg;
        rModal.style.display = 'none';
    }
    const hdr = document.getElementById('r-top-header');
    if (hdr) hdr.style.display = 'none';
    const bp = document.getElementById('r-bottom-progress');
    if (bp) bp.style.display = 'none';

    if (window._needsShopRerenderAfterRoulette) {
        window._needsShopRerenderAfterRoulette = false;
        if (window.currentCategoryId && itemsCache[window.currentCategoryId]) renderItems(itemsCache[window.currentCategoryId]);
        loadCategory(window.currentCategoryId || 2716312);
    }
    if (typeof checkBalance === 'function') checkBalance(true, true);
};

// ================================================================
// 15. СОДЕРЖИМОЕ КЕЙСА, ПРОСМОТР СКИНА, ВЫВОД, ПРОДАЖА И ЗАМЕНА
// ================================================================
window.toggleCaseFaq = function() {
    const content = document.getElementById('case-faq-content');
    const icon = document.getElementById('case-faq-icon');
    if (!content) return;
    const opening = content.style.display === 'none';
    content.style.display = opening ? 'flex' : 'none';
    if (icon) icon.style.transform = opening ? 'rotate(180deg)' : 'rotate(0deg)';
};

window.claimItem = async function(itemId) {
    showShopModal({
        title: "Вывести в Steam?",
        subtitle: "Ожидайте трейд в течение 30 минут.",
        confirmText: "ЗАБРАТЬ",
        confirmClass: "btn-yellow-modal",
        onConfirm: async (closeModal) => {
            const loader = document.getElementById('purchase-loader');
            const loaderText = loader?.querySelector('.loader-text');
            if (loader && loaderText) {
                loader.classList.add('active');
                loaderText.innerText = 'Подключаемся к продавцу...';
                setTimeout(() => { if (loader.classList.contains('active')) loaderText.innerText = 'Ищем лучшую цену...'; }, 4000);
                setTimeout(() => { if (loader.classList.contains('active')) loaderText.innerText = 'Вспоминаем про промокод HATElove на сайте topskin...'; }, 9000);
                setTimeout(() => { if (loader.classList.contains('active')) loaderText.innerText = 'Почти готово...'; }, 14000);
            }
            try {
                const res = await makeApiRequest('/api/v1/user/inventory/withdraw', { history_id: itemId }, 'POST');
                if (res?.status === 'offer_replacement') {
                    closeModal(); loader?.classList.remove('active');
                    return showReplacementChoice(res.options, itemId);
                }
                if (res) customAlert('✅ Успешно! Ожидайте трейд.');
                closeModal(); closeRoulette();
            } catch {
                closeModal();
            } finally {
                loader?.classList.remove('active');
            }
        }
    });
};

window.sellForTickets = function(itemId, price) {
    showShopModal({
        title: `Продать за ${price} 🎟️?`,
        subtitle: "Билеты начислятся моментально.",
        confirmText: "ПРОДАТЬ",
        confirmClass: "btn-purple-modal",
        onConfirm: async (closeModal) => {
            const loader = document.getElementById('purchase-loader');
            if (loader) { loader.classList.add('active'); loader.querySelector('.loader-text').innerText = 'Продаем...'; }
            const tEl = document.getElementById('ticketStats');
            if (tEl && typeof renderBalanceUI === 'function') {
                const cur = parseFloat(tEl.textContent.replace(/\s/g, '').replace(',', '.')) || 0;
                renderBalanceUI(undefined, cur + price);
            }
            try {
                await makeApiRequest('/api/v1/user/inventory/sell', { history_id: itemId }, 'POST');
                customAlert(`Успешно! +${price} билетов.`);
                closeModal(); closeRoulette();
                if (typeof checkBalance === 'function') checkBalance(true);
            } catch {
                if (typeof checkBalance === 'function') checkBalance(true);
                closeModal();
            } finally {
                loader?.classList.remove('active');
            }
        }
    });
};

window._caseContentsReqId = 0;
window._caseContentsPrefetch = null;

function findShopCaseMeta(caseName) {
    const target = String(caseName || '').trim().toLowerCase();
    if (!target) return null;
    const sources = [
        ...(itemsCache[window.currentCategoryId || 2716312] || []),
        ...Object.values(AppCache.getShopAll()).flat()
    ];
    return sources.find(it => String(it?.name || '').trim().toLowerCase() === target) || null;
}

function getIntroSeenKey(caseName) {
    return 'hl_case_intro_seen_' + String(caseName || '').trim().toLowerCase();
}

function prefetchCaseContentsData(caseName) {
    const key = String(caseName || '').trim().toLowerCase();
    if (window._caseContentsPrefetch?.key === key && (Date.now() - window._caseContentsPrefetch.ts) < 60000) {
        return window._caseContentsPrefetch.promise;
    }
    const promise = (async () => {
        const data = await makeApiRequest(`/api/v1/shop/case_contents?case_name=${encodeURIComponent(caseName)}`, {}, 'GET', true);
        if (!Array.isArray(data)) return [];
        data.sort((a, b) => (parseFloat(b.price_rub) || 0) - (parseFloat(a.price_rub) || 0));
        const previewUrls = data
            .slice(0, 12)
            .map(item => formatInspectImgUrl(item.image_url, '200fx200f'))
            .filter(Boolean);
        await preloadImages(previewUrls, {
            timeoutMs: 4500,
            perImageTimeoutMs: 2200,
            concurrency: 4,
            referrerPolicy: 'no-referrer'
        });
        return data;
    })();
    window._caseContentsPrefetch = { key, ts: Date.now(), promise };
    promise.catch(() => {
        if (window._caseContentsPrefetch?.key === key) window._caseContentsPrefetch = null;
    });
    return promise;
}

const DEFAULT_INTRO_SOUND = ''; // если нужен один общий трек на все вступления, укажи '/sounds/имя.mp3'
const INTRO_AUDIO_VOLUME = 0.14; // тихо на фоне (14%)

function playIntroHaptics() {
    const haptic = window.Telegram?.WebApp?.HapticFeedback;
    const timers = [];
    if (haptic?.impactOccurred) {
        const pattern = [
            [0, 'light'],
            [180, 'light'],
            [380, 'medium'],
            [620, 'medium'],
            [880, 'heavy']
        ];
        pattern.forEach(([delay, style]) => {
            timers.push(setTimeout(() => {
                try { haptic.impactOccurred(style); } catch {}
            }, delay));
        });
        if (haptic.notificationOccurred) {
            timers.push(setTimeout(() => {
                try { haptic.notificationOccurred('success'); } catch {}
            }, 1150));
        }
    } else if (typeof navigator?.vibrate === 'function') {
        try { navigator.vibrate([25, 130, 30, 150, 45, 170, 55, 190, 80]); } catch {}
    }
    return () => timers.forEach(clearTimeout);
}

const _introAudioRawCache = new Map();
const _introAudioBufCache = new Map();

function normalizeIntroSoundUrl(rawUrl) {
    let url = String(rawUrl || '').trim();
    if (!url) return '';
    if (!url.startsWith('/') && !/^https?:\/\//i.test(url)) url = '/sounds/' + url;
    return url;
}

function fetchIntroAudioRaw(url) {
    if (!url) return Promise.resolve(null);
    if (_introAudioRawCache.has(url)) return _introAudioRawCache.get(url);
    const p = fetch(url, { cache: 'force-cache' })
        .then(r => (r.ok ? r.arrayBuffer() : null))
        .catch(() => null);
    _introAudioRawCache.set(url, p);
    return p;
}

function preloadIntroSounds(items) {
    const urls = new Set();
    const def = normalizeIntroSoundUrl(DEFAULT_INTRO_SOUND);
    if (def) urls.add(def);
    (items || []).forEach(it => {
        const u = normalizeIntroSoundUrl(it?.ui_intro?.sound_url);
        if (u) urls.add(u);
    });
    urls.forEach(u => fetchIntroAudioRaw(u));
}

function extractCaseGlowRgb(imgUrl, onReady) {
    const fallback = { main: '185, 132, 32', deep: '105, 68, 22' };
    if (!imgUrl) return onReady(fallback);
    if (_caseGlowCache.has(imgUrl)) return onReady(_caseGlowCache.get(imgUrl));

    const hslToRgbStr = (h, s, l) => {
        const c = (1 - Math.abs(2 * l - 1)) * s;
        const x = c * (1 - Math.abs(((h * 6) % 2) - 1));
        const m = l - c / 2;
        let r = 0, g = 0, b = 0;
        const sec = Math.floor(h * 6) % 6;
        if (sec === 0) [r, g, b] = [c, x, 0];
        else if (sec === 1) [r, g, b] = [x, c, 0];
        else if (sec === 2) [r, g, b] = [0, c, x];
        else if (sec === 3) [r, g, b] = [0, x, c];
        else if (sec === 4) [r, g, b] = [x, 0, c];
        else [r, g, b] = [c, 0, x];
        return `${Math.round((r + m) * 255)}, ${Math.round((g + m) * 255)}, ${Math.round((b + m) * 255)}`;
    };

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
        try {
            const canvas = document.createElement('canvas');
            canvas.width = 24;
            canvas.height = 24;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            ctx.drawImage(img, 0, 0, 24, 24);
            const data = ctx.getImageData(0, 0, 24, 24).data;

            let rSum = 0, gSum = 0, bSum = 0, wSum = 0;
            for (let i = 0; i < data.length; i += 4) {
                if (data[i + 3] < 120) continue;
                const r = data[i], g = data[i + 1], b = data[i + 2];
                const max = Math.max(r, g, b), min = Math.min(r, g, b);
                if (max < 35) continue;
                const lum = r * 0.299 + g * 0.587 + b * 0.114;
                const sat = (max - min) / max;
                if (lum > 220 || sat < 0.18) continue;
                const w = sat * sat * (1 - Math.abs(lum - 130) / 145);
                if (w <= 0) continue;
                rSum += r * w; gSum += g * w; bSum += b * w; wSum += w;
            }

            if (wSum <= 0) {
                _caseGlowCache.set(imgUrl, fallback);
                return onReady(fallback);
            }

            const rn = (rSum / wSum) / 255;
            const gn = (gSum / wSum) / 255;
            const bn = (bSum / wSum) / 255;
            const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
            const d = max - min;
            let h = 0;
            if (d > 0) {
                if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
                else if (max === gn) h = ((bn - rn) / d + 2) / 6;
                else h = ((rn - gn) / d + 4) / 6;
            }
            const lRaw = (max + min) / 2;
            const sRaw = d === 0 ? 0 : d / (1 - Math.abs(2 * lRaw - 1));

            const s = Math.min(0.76, Math.max(0.42, sRaw));
            const lMain = Math.min(0.42, Math.max(0.28, lRaw * 0.72));
            const lDeep = lMain * 0.62;

            const res = { main: hslToRgbStr(h, s, lMain), deep: hslToRgbStr(h, s * 0.9, lDeep) };
            _caseGlowCache.set(imgUrl, res);
            onReady(res);
        } catch {
            _caseGlowCache.set(imgUrl, fallback);
            onReady(fallback);
        }
    };
    img.onerror = () => onReady(fallback);
    img.src = imgUrl;
}

function startIntroAudio(rawUrl) {
    const url = normalizeIntroSoundUrl(rawUrl);
    if (!url) return null;

    if (window._activeIntroAudioStop) {
        try { window._activeIntroAudioStop(true); } catch {}
    }

    let muted = false;
    let stopped = false;
    let fadeTimer = null;
    let gainNode = null;
    let sourceNode = null;
    let fallbackAudio = null;
    let unlockHandler = null;

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    let ctx = null;
    if (AudioCtx) {
        try {
            if (!window._introAudioCtx || window._introAudioCtx.state === 'closed') {
                window._introAudioCtx = new AudioCtx();
            }
            ctx = window._introAudioCtx;
            if (ctx.state === 'suspended') ctx.resume().catch(() => {});
        } catch {
            ctx = null;
        }
    }

    const bindUnlockRetry = (fn) => {
        if (unlockHandler || stopped) return;
        unlockHandler = () => {
            if (unlockHandler) {
                document.removeEventListener('pointerdown', unlockHandler, true);
                document.removeEventListener('touchstart', unlockHandler, true);
                unlockHandler = null;
            }
            if (!stopped) fn();
        };
        document.addEventListener('pointerdown', unlockHandler, { once: true, capture: true });
        document.addEventListener('touchstart', unlockHandler, { once: true, capture: true });
    };

    const startFallbackAudio = () => {
        if (stopped) return;
        const audio = new Audio(url);
        audio.loop = true;
        audio.preload = 'auto';
        audio.playsInline = true;
        audio.muted = muted;
        audio.volume = muted ? 0 : 0.01;
        fallbackAudio = audio;

        const runFade = () => {
            if (fadeTimer || stopped || muted) return;
            let step = 0;
            fadeTimer = setInterval(() => {
                if (stopped || muted) { clearInterval(fadeTimer); fadeTimer = null; return; }
                step++;
                try { audio.volume = Math.min(INTRO_AUDIO_VOLUME, (INTRO_AUDIO_VOLUME / 10) * step); } catch {}
                if (step >= 10) { clearInterval(fadeTimer); fadeTimer = null; }
            }, 80);
        };

        const tryPlay = () => {
            if (stopped) return;
            const p = audio.play();
            if (p && typeof p.then === 'function') {
                p.then(runFade).catch(() => bindUnlockRetry(tryPlay));
            } else {
                runFade();
            }
        };
        tryPlay();
    };

    const playBuffer = (buf) => {
        if (stopped || !ctx) return;
        if (ctx.state === 'suspended') {
            ctx.resume().catch(() => bindUnlockRetry(() => ctx.resume().catch(() => {})));
        }
        try {
            sourceNode = ctx.createBufferSource();
            sourceNode.buffer = buf;
            sourceNode.loop = true;
            gainNode = ctx.createGain();
            const now = ctx.currentTime;
            gainNode.gain.setValueAtTime(0.0001, now);
            sourceNode.connect(gainNode);
            gainNode.connect(ctx.destination);
            sourceNode.start(0);
            if (!muted) {
                gainNode.gain.linearRampToValueAtTime(INTRO_AUDIO_VOLUME, now + 0.9);
            }
        } catch {
            sourceNode = null;
            gainNode = null;
            startFallbackAudio();
        }
    };

    if (ctx && _introAudioBufCache.has(url)) {
        playBuffer(_introAudioBufCache.get(url));
    } else if (ctx) {
        (async () => {
            try {
                const raw = await fetchIntroAudioRaw(url);
                if (stopped) return;
                if (!raw) return startFallbackAudio();
                const buf = await ctx.decodeAudioData(raw.slice(0));
                _introAudioBufCache.set(url, buf);
                if (!stopped) playBuffer(buf);
            } catch {
                if (!stopped) startFallbackAudio();
            }
        })();
    } else {
        startFallbackAudio();
    }

    const setMuted = (nextMuted) => {
        muted = Boolean(nextMuted);
        if (gainNode && ctx) {
            const now = ctx.currentTime;
            gainNode.gain.cancelScheduledValues(now);
            gainNode.gain.setValueAtTime(Math.max(0.0001, gainNode.gain.value), now);
            gainNode.gain.linearRampToValueAtTime(muted ? 0.0001 : INTRO_AUDIO_VOLUME, now + 0.15);
        } else if (fallbackAudio) {
            fallbackAudio.muted = muted;
            if (!muted) { try { fallbackAudio.volume = INTRO_AUDIO_VOLUME; } catch {} }
        }
        return muted;
    };

    const stop = (immediate = false) => {
        if (stopped) return;
        stopped = true;
        if (fadeTimer) { clearInterval(fadeTimer); fadeTimer = null; }
        if (unlockHandler) {
            document.removeEventListener('pointerdown', unlockHandler, true);
            document.removeEventListener('touchstart', unlockHandler, true);
            unlockHandler = null;
        }
        if (window._activeIntroAudioStop === stop) window._activeIntroAudioStop = null;

        const finalize = () => {
            if (sourceNode) {
                try { sourceNode.stop(); } catch {}
                try { sourceNode.disconnect(); } catch {}
                sourceNode = null;
            }
            if (gainNode) {
                try { gainNode.disconnect(); } catch {}
                gainNode = null;
            }
            if (fallbackAudio) {
                try { fallbackAudio.pause(); fallbackAudio.currentTime = 0; } catch {}
                fallbackAudio = null;
            }
        };

        if (immediate || muted) {
            finalize();
            return;
        }

        if (gainNode && ctx) {
            const now = ctx.currentTime;
            gainNode.gain.cancelScheduledValues(now);
            gainNode.gain.setValueAtTime(Math.max(0.0001, gainNode.gain.value), now);
            gainNode.gain.linearRampToValueAtTime(0.0001, now + 0.22);
            setTimeout(finalize, 240);
        } else if (fallbackAudio) {
            const startVol = fallbackAudio.volume || INTRO_AUDIO_VOLUME;
            let s = 0;
            const t = setInterval(() => {
                s++;
                try { if (fallbackAudio) fallbackAudio.volume = Math.max(0, startVol * (1 - s / 5)); } catch {}
                if (s >= 5) { clearInterval(t); finalize(); }
            }, 40);
        } else {
            finalize();
        }
    };

    window._activeIntroAudioStop = stop;
    return { stop, toggleMute: () => setMuted(!muted) };
}

window.openCaseIntroModal = function(caseName, casePriceCoins, forceOpen = false) {
    const meta = findShopCaseMeta(caseName);
    const intro = meta?.ui_intro;
    if (!intro || !intro.text) {
        if (!forceOpen) window.openCaseContents(null, caseName, casePriceCoins, true);
        return;
    }

    document.getElementById('case-intro-modal')?.remove();
    lockAppScroll();

    const cancelHaptics = playIntroHaptics();
    const soundUrl = intro.sound_url || DEFAULT_INTRO_SOUND;
    const audioPlayer = soundUrl ? startIntroAudio(soundUrl) : null;

    if (!forceOpen) prefetchCaseContentsData(caseName);

    const cleanName = String(caseName || '').replace(/^(Кейс|Case)\s*\|\s*/i, '').trim();
    const titleText = intro.title || cleanName;
    const showKicker = Boolean(intro.title && intro.title.trim().toLowerCase() !== cleanName.toLowerCase());
    const caseImg = meta?.replaced_image_url || meta?.image_url || '';
    const formattedBody = escapeHTML(intro.text).replace(/\n/g, '<br>');
    const totalSec = forceOpen ? 0 : Math.max(0, Number(intro.auto_close_sec) || 0);

    let rawLink = String(intro.link_url || '').trim();
    if (rawLink && !/^https?:\/\//i.test(rawLink)) {
        if (rawLink.startsWith('@')) rawLink = 'https://t.me/' + rawLink.slice(1);
        else if (rawLink.includes('.') && !rawLink.includes(' ')) rawLink = 'https://' + rawLink;
    }
    const hasLink = /^https?:\/\//i.test(rawLink);

    let linkBtnHtml = '';
    if (hasLink) {
        const low = rawLink.toLowerCase();
        let icon = 'fa-solid fa-link', fallbackLabel = 'Перейти', accent = '#e4e4e7', bg = 'rgba(255,255,255,0.07)', border = 'rgba(255,255,255,0.16)';
        if (low.includes('twitch.tv')) {
            icon = 'fa-brands fa-twitch'; fallbackLabel = 'Twitch'; accent = '#c084fc'; bg = 'rgba(145,70,255,0.16)'; border = 'rgba(168,85,247,0.42)';
        } else if (low.includes('t.me/') || low.includes('telegram.me/')) {
            icon = 'fa-brands fa-telegram'; fallbackLabel = 'Telegram'; accent = '#38bdf8'; bg = 'rgba(42,171,238,0.15)'; border = 'rgba(56,189,248,0.42)';
        } else if (low.includes('youtube.com') || low.includes('youtu.be')) {
            icon = 'fa-brands fa-youtube'; fallbackLabel = 'YouTube'; accent = '#f87171'; bg = 'rgba(239,68,68,0.15)'; border = 'rgba(248,113,113,0.42)';
        } else if (low.includes('vk.com')) {
            icon = 'fa-brands fa-vk'; fallbackLabel = 'VK'; accent = '#60a5fa'; bg = 'rgba(59,130,246,0.15)'; border = 'rgba(96,165,250,0.42)';
        } else if (low.includes('steamcommunity.com')) {
            icon = 'fa-brands fa-steam'; fallbackLabel = 'Steam'; accent = '#7dd3fc'; bg = 'rgba(56,189,248,0.14)'; border = 'rgba(125,211,252,0.4)';
        } else if (low.includes('tiktok.com')) {
            icon = 'fa-brands fa-tiktok'; fallbackLabel = 'TikTok'; accent = '#f4f4f5'; bg = 'rgba(255,255,255,0.09)'; border = 'rgba(255,255,255,0.24)';
        }
        const label = intro.link_label || fallbackLabel;
        linkBtnHtml = `<button type="button" id="ci-link-btn" class="ci-link-pill" style="background:${bg};border:1px solid ${border};color:${accent};">
            <i class="${icon}" style="font-size:12px;"></i>
            <span style="color:#fff;">${escapeHTML(label)}</span>
            <i class="fa-solid fa-arrow-up-right-from-square" style="font-size:8.5px;opacity:0.65;"></i>
        </button>`;
    }

    const overlay = document.createElement('div');
    overlay.id = 'case-intro-modal';
    overlay.className = 'ci-overlay';

    overlay.innerHTML = `<style>
        @keyframes ciBgIn{0%{opacity:0}100%{opacity:1}}
        @keyframes ciHeroIn{0%{opacity:0;transform:scale(0.68) translateY(30px);filter:blur(12px)}100%{opacity:1;transform:scale(1) translateY(0);filter:blur(0)}}
        @keyframes ciFloat{0%,100%{transform:translateY(0)}50%{transform:translateY(-7px)}}
        @keyframes ciAuraPulse{0%,100%{opacity:0.48;transform:translate(-50%,-50%) scale(0.95)}50%{opacity:0.82;transform:translate(-50%,-50%) scale(1.08)}}
        @keyframes ciFadeUp{0%{opacity:0;transform:translateY(18px)}100%{opacity:1;transform:translateY(0)}}
        .ci-overlay{position:fixed;inset:0;z-index:2147483645;display:flex;align-items:center;justify-content:center;padding:calc(18px + max(env(safe-area-inset-top,0px),var(--tg-safe-area-inset-top,0px)) + var(--tg-content-safe-area-inset-top,0px)) 18px calc(18px + env(safe-area-inset-bottom,0px));box-sizing:border-box;background:rgba(6,6,10,0.94);backdrop-filter:blur(22px);-webkit-backdrop-filter:blur(22px);overflow:hidden;animation:ciBgIn 0.55s ease-out forwards;transition:opacity 0.25s ease;}
        .ci-bg-glow{position:absolute;top:24%;left:50%;width:340px;height:340px;transform:translate(-50%,-50%);object-fit:contain;filter:blur(75px) saturate(1.9) brightness(0.42);opacity:0.75;pointer-events:none;z-index:0;}
        .ci-overlay.is-closing{opacity:0;}
        .ci-overlay.is-closing .ci-box{transform:scale(0.95) translateY(8px);opacity:0;transition:all 0.22s ease;}
        .ci-box{position:relative;z-index:2;width:100%;max-width:340px;max-height:100%;display:flex;flex-direction:column;align-items:center;text-align:center;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Display','Segoe UI',Roboto,sans-serif;}
        .ci-hero{position:relative;display:flex;align-items:center;justify-content:center;margin-bottom:6px;flex-shrink:0;}
        .ci-aura-img{position:absolute;top:52%;left:50%;width:190px;height:190px;object-fit:contain;filter:blur(36px) saturate(2) brightness(0.55);opacity:0.65;pointer-events:none;animation:ciAuraPulse 4.6s ease-in-out infinite;}
        .ci-img{position:relative;z-index:2;width:clamp(170px,52vw,220px);height:clamp(170px,52vw,220px);max-height:30vh;object-fit:contain;filter:drop-shadow(0 16px 28px rgba(0,0,0,0.78));opacity:0;animation:ciHeroIn 1.15s cubic-bezier(0.16,1,0.3,1) 0.08s forwards,ciFloat 4.8s ease-in-out 1.25s infinite;}
        .ci-kicker{font-size:9px;font-weight:800;letter-spacing:1.3px;text-transform:uppercase;color:#fbbf24;background:rgba(251,191,36,0.09);border:1px solid rgba(251,191,36,0.26);padding:3px 10px;border-radius:999px;margin-bottom:6px;flex-shrink:0;opacity:0;animation:ciFadeUp 0.72s cubic-bezier(0.16,1,0.3,1) 0.32s forwards;}
        .ci-title{font-size:20px;font-weight:900;letter-spacing:-0.2px;margin:0 0 12px;line-height:1.15;flex-shrink:0;background:linear-gradient(180deg,#ffffff 0%,#d4d4d8 100%);-webkit-background-clip:text;color:transparent;opacity:0;animation:ciFadeUp 0.78s cubic-bezier(0.16,1,0.3,1) 0.48s forwards;}
        .ci-text-card{width:100%;max-height:30vh;overflow-y:auto;-webkit-overflow-scrolling:touch;background:linear-gradient(180deg,rgba(255,255,255,0.055) 0%,rgba(255,255,255,0.02) 100%);border:1px solid rgba(255,255,255,0.09);border-top-color:rgba(255,255,255,0.16);border-radius:16px;padding:13px 15px;margin-bottom:14px;font-size:12.5px;line-height:1.58;color:#e4e4e7;text-align:left;box-sizing:border-box;word-break:break-word;box-shadow:0 12px 30px rgba(0,0,0,0.38);opacity:0;animation:ciFadeUp 0.85s cubic-bezier(0.16,1,0.3,1) 0.66s forwards;}
        .ci-text-card::-webkit-scrollbar{width:3px;}
        .ci-text-card::-webkit-scrollbar-thumb{background:rgba(255,255,255,0.18);border-radius:3px;}
        .ci-actions{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:8px;width:100%;flex-shrink:0;opacity:0;animation:ciFadeUp 0.85s cubic-bezier(0.16,1,0.3,1) 0.86s forwards;}
        .ci-link-pill{display:inline-flex;align-items:center;justify-content:center;gap:7px;padding:8px 14px;border-radius:999px;font-size:11px;font-weight:700;cursor:pointer;transition:transform 0.15s ease,filter 0.15s ease;backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);}
        .ci-link-pill:active{transform:scale(0.95);}
        .ci-continue-pill{position:relative;overflow:hidden;display:inline-flex;align-items:center;justify-content:center;gap:7px;padding:8px 18px;border-radius:999px;background:rgba(255,255,255,0.1);border:1px solid rgba(255,255,255,0.2);color:#fff;font-size:11px;font-weight:700;letter-spacing:0.2px;cursor:pointer;transition:transform 0.15s ease,background 0.15s ease;backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);}
        .ci-continue-pill:active{transform:scale(0.95);}
        .ci-continue-fill{position:absolute;inset:0;background:linear-gradient(90deg,rgba(251,191,36,0.22) 0%,rgba(168,85,247,0.28) 100%);transform-origin:left center;transition:transform 0.1s linear;pointer-events:none;}
        .ci-continue-inner{position:relative;z-index:2;display:inline-flex;align-items:center;gap:6px;}
        .ci-timer-val{font-size:10px;font-weight:800;font-variant-numeric:tabular-nums;color:#fbbf24;opacity:0.95;}
        .ci-pause-hint{font-size:9.5px;color:#71717a;margin-top:8px;min-height:12px;opacity:0;animation:ciFadeUp 0.75s ease 1.02s forwards;}
        .ci-close-btn{background:transparent;border:none;color:#71717a;font-size:10.5px;font-weight:600;padding:6px 14px;margin-top:2px;cursor:pointer;flex-shrink:0;opacity:0;animation:ciFadeUp 0.75s ease 1.1s forwards;}
        .ci-mute-btn{position:fixed;top:calc(max(env(safe-area-inset-top,0px),var(--tg-safe-area-inset-top,0px)) + var(--tg-content-safe-area-inset-top,0px) + 72px);right:16px;z-index:10;width:36px;height:36px;border-radius:50%;background:rgba(255,255,255,0.09);border:1px solid rgba(255,255,255,0.18);color:#e4e4e7;font-size:13px;display:flex;align-items:center;justify-content:center;cursor:pointer;backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);transition:transform 0.15s,color 0.15s;opacity:0;animation:ciFadeUp 0.6s ease 0.4s forwards;}
        .ci-mute-btn:active{transform:scale(0.9);}
        body.desktop-mode .ci-box{max-width:94%;}
        body.desktop-mode .ci-img{width:205px;height:205px;max-height:28vh;}
        body.desktop-mode .ci-aura-img{width:215px;height:215px;}
        body.desktop-mode .ci-title{font-size:18px;margin-bottom:8px;}
        body.desktop-mode .ci-text-card{max-height:42vh;padding:14px 16px;font-size:12.5px;line-height:1.52;}
        @media (min-width: 768px){
            .ci-box{max-width:480px;}
            .ci-img{width:240px;height:240px;max-height:32vh;}
            .ci-aura-img{width:250px;height:250px;}
            .ci-title{font-size:20px;margin-bottom:10px;}
            .ci-text-card{max-height:44vh;padding:16px 18px;font-size:13px;line-height:1.55;}
            .ci-link-pill,.ci-continue-pill{padding:9px 18px;font-size:11.5px;}
        }
    </style>
    ${caseImg ? `<img src="${escapeHTML(caseImg)}" class="ci-bg-glow" alt="">` : ''}
    ${audioPlayer ? '<button type="button" id="ci-mute-btn" class="ci-mute-btn" title="Звук"><i class="fa-solid fa-volume-low"></i></button>' : ''}
    <div class="ci-box">
        ${caseImg ? `<div class="ci-hero"><img src="${escapeHTML(caseImg)}" class="ci-aura-img" alt=""><img src="${escapeHTML(caseImg)}" class="ci-img" alt=""></div>` : ''}
        ${showKicker ? `<div class="ci-kicker">${escapeHTML(cleanName)}</div>` : ''}
        <div class="ci-title">${escapeHTML(titleText)}</div>
        <div class="ci-text-card" id="ci-text-card">${formattedBody}</div>
        <div class="ci-actions">
            ${linkBtnHtml}
            <button type="button" id="ci-continue-btn" class="ci-continue-pill">
                ${totalSec > 0 ? '<div class="ci-continue-fill" id="ci-progress-bar"></div>' : ''}
                <span class="ci-continue-inner">
                    <span>${forceOpen ? 'Вернуться к дропу' : 'Продолжить'}</span>
                    ${totalSec > 0 ? `<span class="ci-timer-val" id="ci-timer-pill">${totalSec}с</span>` : '<i class="fa-solid fa-chevron-right" style="font-size:9px;opacity:0.75;"></i>'}
                </span>
            </button>
        </div>
        <div class="ci-pause-hint" id="ci-pause-hint">${totalSec > 0 ? 'Коснитесь текста, чтобы поставить на паузу' : ''}</div>
        <button type="button" id="ci-close-btn" class="ci-close-btn">Закрыть</button>
    </div>`;

    document.body.appendChild(overlay);

    let timerId = null;
    let remainingMs = totalSec * 1000;
    let lastTick = performance.now();
    let isPaused = false;
    let isClosed = false;

    const onVisibilityHide = () => {
        if (document.hidden) audioPlayer?.stop(true);
    };
    document.addEventListener('visibilitychange', onVisibilityHide);

    const cleanup = () => {
        if (isClosed) return;
        isClosed = true;
        cancelHaptics();
        audioPlayer?.stop(false);
        document.removeEventListener('visibilitychange', onVisibilityHide);
        if (timerId) clearInterval(timerId);
        overlay.classList.add('is-closing');
        unlockAppScroll();
        setTimeout(() => overlay.remove(), 220);
    };

    const proceedToDrop = () => {
        if (isClosed) return;
        if (forceOpen) {
            cleanup();
            return;
        }
        if (intro.once_per_session) {
            AppCache.setRaw(getIntroSeenKey(caseName), 'true', 'session');
        }
        cleanup();
        window.Telegram?.WebApp?.HapticFeedback?.impactOccurred?.('light');
        window.openCaseContents(null, caseName, casePriceCoins, true);
    };

    const pauseTimer = () => {
        if (totalSec <= 0 || isPaused) return;
        isPaused = true;
        const hint = overlay.querySelector('#ci-pause-hint');
        if (hint) hint.textContent = 'Таймер на паузе';
        const pill = overlay.querySelector('#ci-timer-pill');
        if (pill) pill.innerHTML = '<i class="fa-solid fa-pause" style="font-size:8px;"></i>';
    };

    const textCard = overlay.querySelector('#ci-text-card');
    textCard?.addEventListener('click', pauseTimer);
    textCard?.addEventListener('scroll', pauseTimer, { passive: true });

    overlay.querySelector('#ci-mute-btn')?.addEventListener('click', function(e) {
        e.stopPropagation();
        if (!audioPlayer) return;
        const isMuted = audioPlayer.toggleMute();
        this.innerHTML = isMuted ? '<i class="fa-solid fa-volume-xmark"></i>' : '<i class="fa-solid fa-volume-low"></i>';
        this.style.color = isMuted ? '#71717a' : '#d4d4d8';
        window.Telegram?.WebApp?.HapticFeedback?.selectionChanged?.();
    });

    overlay.querySelector('#ci-link-btn')?.addEventListener('click', () => {
        pauseTimer();
        audioPlayer?.stop(false);
        window.Telegram?.WebApp?.HapticFeedback?.impactOccurred?.('light');
        if ((rawLink.toLowerCase().includes('t.me/') || rawLink.toLowerCase().includes('telegram.me/')) && window.Telegram?.WebApp?.openTelegramLink) {
            Telegram.WebApp.openTelegramLink(rawLink);
        } else if (window.Telegram?.WebApp?.openLink) {
            Telegram.WebApp.openLink(rawLink);
        } else {
            window.open(rawLink, '_blank');
        }
    });

    overlay.querySelector('#ci-continue-btn').onclick = proceedToDrop;
    overlay.querySelector('#ci-close-btn').onclick = cleanup;
    overlay.onclick = (e) => { if (e.target === overlay) cleanup(); };

    if (totalSec > 0) {
        const pill = overlay.querySelector('#ci-timer-pill');
        const bar = overlay.querySelector('#ci-progress-bar');
        timerId = setInterval(() => {
            if (isPaused || isClosed) {
                lastTick = performance.now();
                return;
            }
            const now = performance.now();
            remainingMs -= (now - lastTick);
            lastTick = now;

            if (remainingMs <= 0) {
                proceedToDrop();
                return;
            }
            if (pill) pill.textContent = Math.ceil(remainingMs / 1000) + 'с';
            if (bar) bar.style.transform = `scaleX(${Math.max(0, remainingMs / (totalSec * 1000))})`;
        }, 100);
    }
};

window.openCaseContents = async function(event, caseName, casePriceCoins, skipIntro = false) {
    event?.stopPropagation();

    const meta = findShopCaseMeta(caseName);
    const intro = meta?.ui_intro;
    if (!skipIntro && intro && intro.text) {
        const alreadySeen = intro.once_per_session && AppCache.getRaw(getIntroSeenKey(caseName), 'session') === 'true';
        if (!alreadySeen) {
            window.openCaseIntroModal(caseName, casePriceCoins, false);
            return;
        }
    }

    const modal = document.getElementById('case-contents-modal');
    const list = document.getElementById('case-items-list');
    const loader = document.getElementById('contents-loader');
    const loaderText = loader?.querySelector('span');
    let statsBlock = document.getElementById('case-stats-block');
    if (!statsBlock && list) {
        statsBlock = document.createElement('div');
        statsBlock.id = 'case-stats-block';
        list.parentNode.insertBefore(statsBlock, list);
    }

    const reqId = ++window._caseContentsReqId;

    modal?.classList.remove('hidden');
    if (loaderText) loaderText.textContent = 'Загрузка скинов...';
    if (loader) loader.style.display = 'flex';
    if (list) { list.innerHTML = ''; list.style.display = 'none'; }
    if (statsBlock) { statsBlock.innerHTML = ''; statsBlock.style.display = 'none'; }

    try {
        const key = String(caseName || '').trim().toLowerCase();
        let data;
        if (window._caseContentsPrefetch?.key === key && (Date.now() - window._caseContentsPrefetch.ts) < 60000) {
            data = await window._caseContentsPrefetch.promise;
        } else {
            data = await makeApiRequest(`/api/v1/shop/case_contents?case_name=${encodeURIComponent(caseName)}`, {}, 'GET', true);
            if (reqId !== window._caseContentsReqId || modal?.classList.contains('hidden')) return;
            if (!Array.isArray(data)) data = [];
            data.sort((a, b) => (parseFloat(b.price_rub) || 0) - (parseFloat(a.price_rub) || 0));
            const previewUrls = data
                .slice(0, 12)
                .map(item => formatInspectImgUrl(item.image_url, '200fx200f'))
                .filter(Boolean);
            await preloadImages(previewUrls, {
                timeoutMs: 4500,
                perImageTimeoutMs: 2200,
                concurrency: 4,
                referrerPolicy: 'no-referrer',
                onProgress: (loaded, total) => {
                    if (reqId === window._caseContentsReqId && loaderText && total > 0) {
                        loaderText.textContent = `Загрузка скинов (${loaded}/${total})...`;
                    }
                }
            });
        }

        if (reqId !== window._caseContentsReqId || modal?.classList.contains('hidden')) return;

        let totalW = 0, goodW = 0;
        data.forEach(item => {
            const w = parseFloat(item.chance_weight) || 0;
            totalW += w;
            if (casePriceCoins && (parseFloat(item.price_rub) || 0) >= casePriceCoins * 0.4) goodW += w;
        });
        const profitChance = totalW > 0 ? ((goodW / totalW) * 100).toFixed(1) : 0;

        const priceHtml = casePriceCoins
            ? `${casePriceCoins} <i class="fa-solid fa-coins" style="color:#fbbf24;font-size:12px;"></i>`
            : `<span style="font-size:12px;font-weight:800;color:#d8b4fe;"><i class="fa-solid fa-ticket" style="font-size:10px;margin-right:3px;"></i>Купон</span>`;
        const chanceHtml = casePriceCoins
            ? `<div class="rfl-stat-val" style="color:${profitChance > 15 ? '#4ade80' : '#fbbf24'};">${profitChance}%</div>`
            : `<div class="rfl-stat-val" style="color:#a1a1aa;">--</div>`;

        const safeCaseJs = String(caseName || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        const safePriceArg = casePriceCoins ? casePriceCoins : 'null';
        const introReopenBtn = (intro && intro.text)
            ? `<button type="button" onclick="openCaseIntroModal('${safeCaseJs}',${safePriceArg},true)" style="width:100%;margin-top:8px;padding:7px 10px;border-radius:9px;background:rgba(56,189,248,0.12);border:1px solid rgba(56,189,248,0.35);color:#7dd3fc;font-size:10.5px;font-weight:700;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;"><i class="fa-solid fa-quote-left" style="font-size:9.5px;"></i> О кейсе</button>`
            : '';

        statsBlock.innerHTML = `<div class="rfl-stats-card">
            <div class="rfl-stats-row">
                <div class="rfl-stat-col"><div class="rfl-stat-lbl">Шанс на хороший скин</div>${chanceHtml}</div>
                <div class="rfl-stat-divider"></div>
                <div class="rfl-stat-col"><div class="rfl-stat-lbl">Цена кейса</div><div class="rfl-stat-val" style="color:#fff;">${priceHtml}</div></div>
            </div>
            ${introReopenBtn}
            <div class="rfl-faq-box">
                <div class="rfl-faq-head" onclick="toggleCaseFaq()"><span><i class="fa-solid fa-circle-info" style="color:#d8b4fe;margin-right:5px;"></i>Важно знать</span><i id="case-faq-icon" class="fa-solid fa-chevron-down" style="color:#a1a1aa;font-size:9px;transition:transform 0.2s;"></i></div>
                <div id="case-faq-content" class="rfl-faq-body" style="display:none;">
                    <div class="rfl-faq-item"><i class="fa-solid fa-circle-exclamation" style="color:#fbbf24;"></i><span><b>Окупаемость:</b> считается строго от цены кейса в монетах (<i class="fa-solid fa-coins" style="color:#fbbf24;"></i>).</span></div>
                    <div class="rfl-faq-item"><i class="fa-solid fa-ticket" style="color:#c084fc;"></i><span><b>Билеты:</b> валюта вашей активности. Скины на неё не равняются, окуп по ним не считается.</span></div>
                    <div class="rfl-faq-item"><i class="fa-solid fa-shield-halved" style="color:#4ade80;"></i><span><b>Система Гаранта:</b> защищает от минуса — накопите нужное число открытий, и выпадет скин не дешевле кейса. Работает за монеты и за билеты.</span></div>
                    <div class="rfl-faq-item"><i class="fa-solid fa-gift" style="color:#fbbf24;"></i><span><b>Бесплатный проект:</b> вы не тратите реальные деньги. Баланс настроен для стабильной работы проекта.</span></div>
                    <div class="rfl-faq-item"><i class="fa-brands fa-steam" style="color:#a1a1aa;"></i><span><b>Цены:</b> ориентировочные и могут незначительно отличаться от Торговой площадки Steam.</span></div>
                </div>
            </div>
        </div>`;

        window._currentCaseContentsData = data;
        list.innerHTML = data.map((item, idx) => {
            const r = (item.rarity || '').toLowerCase();
            const rClass = r.includes('gold') ? 'gold' : r.includes('red') ? 'red' : r.includes('pink') ? 'pink' : r.includes('purple') ? 'purple' : 'blue';
            const pRub = parseFloat(item.price_rub) || 0;
            let pColor = casePriceCoins ? '#ff453a' : '#fbbf24', optStyle = '';
            if (casePriceCoins) {
                if (pRub > casePriceCoins) { pColor = '#4ade80'; optStyle = 'border-color:rgba(74,222,128,0.32);background:linear-gradient(135deg,rgba(52,199,89,0.1) 0%,rgba(18,18,24,0.65) 100%);'; }
                else if (pRub >= casePriceCoins * 0.5) { pColor = '#fbbf24'; optStyle = 'border-color:rgba(251,191,36,0.3);background:linear-gradient(135deg,rgba(251,191,36,0.08) 0%,rgba(18,18,24,0.65) 100%);'; }
            }
const thumbUrl = formatInspectImgUrl(item.image_url, '200fx200f');
            return `<div class="content-item rfl-drop-card ${rClass}" style="${optStyle}" onclick="openCaseSkinInspect(${idx})"><img src="${thumbUrl}" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="if(!this.dataset.retry){this.dataset.retry='1';setTimeout(()=>{this.src=this.src},600);}"><div class="content-name">${escapeHTML((item.name || '').split('|').pop().trim())}</div><div class="content-quality">${escapeHTML(item.condition || 'FN')}</div><div class="rfl-drop-price" style="color:${pColor};">${pRub} <i class="fa-solid fa-coins"></i></div></div>`;        }).join('');

        if (statsBlock) statsBlock.style.display = '';
        if (list) list.style.display = '';
    } catch {
        if (reqId !== window._caseContentsReqId) return;
        if (list) {
            list.style.display = '';
            list.innerHTML = '<div style="text-align:center;grid-column:1/-1;color:#ff453a;padding:20px;">Ошибка загрузки содержимого</div>';
        }
    } finally {
        if (reqId === window._caseContentsReqId && loader) loader.style.display = 'none';
    }
};

window.closeContentsModal = () => {
    window._caseContentsReqId++;
    document.getElementById('case-contents-modal')?.classList.add('hidden');
};

function formatCaseSkinWearRu(cond, title = '') {
    const shortMap = { FN: 'Прямо с завода', MW: 'Немного поношенное', FT: 'После полевых испытаний', WW: 'Поношенное', BS: 'Закалённое в боях' };
    const c = String(cond || '').trim().toUpperCase();
    if (shortMap[c]) return shortMap[c];
    const raw = (String(cond || '') + ' ' + String(title || '')).toLowerCase();
    if (raw.includes('factory new') || raw.includes('прямо с завода')) return shortMap.FN;
    if (raw.includes('minimal wear') || raw.includes('немного поношенное')) return shortMap.MW;
    if (raw.includes('field-tested') || raw.includes('после полевых')) return shortMap.FT;
    if (raw.includes('well-worn') || raw.includes('поношенное')) return shortMap.WW;
    if (raw.includes('battle-scarred') || raw.includes('закален')) return shortMap.BS;
    return 'Базовое';
}

function formatCaseSkinRarityRu(rarity) {
    const r = String(rarity || '').toLowerCase().trim();
    if (/common|consumer|ширпотреб/.test(r)) return { name: 'Ширпотреб', color: '#b0c3d9' };
    if (/industrial|промышлен/.test(r)) return { name: 'Промышленное', color: '#5e98d9' };
    if (/mil-spec|blue|rare|армейск/.test(r)) return { name: 'Армейское', color: '#4b69ff' };
    if (/restricted|purple|mythical|запрещен/.test(r)) return { name: 'Запрещённое', color: '#8847ff' };
    if (/classified|pink|legendary|засекречен/.test(r)) return { name: 'Засекреченное', color: '#d32ce6' };
    if (/covert|red|ancient|тайное/.test(r)) return { name: 'Тайное', color: '#eb4b4b' };
    if (/extraordinary|gold|immortal|нож|перчатк/.test(r)) return { name: 'Необычайное', color: '#ffd700' };
    return { name: 'Армейское', color: '#4b69ff' };
}

window.openCaseSkinInspect = function(index) {
    const item = (window._currentCaseContentsData || [])[index];
    const modal = document.getElementById('skin-inspect-modal');
    const img = document.getElementById('inspect-skin-img');
    if (!item || !modal || !img) return;

    img.classList.remove('zoomed'); modal.classList.remove('is-zoomed');
    const nextSrc = formatInspectImgUrl(item.image_url);
    if (img.getAttribute('src') !== nextSrc) {
        img.style.opacity = '0';
        img.onload = () => { img.style.opacity = '1'; };
        img.src = nextSrc;
        if (img.complete && img.naturalWidth > 0) img.style.opacity = '1';
    } else {
        img.style.opacity = '1';
    }

    document.getElementById('inspect-skin-title').textContent = item.name || 'Скин';
    const wearEl = document.getElementById('inspect-skin-wear');
    const isNoCond = /sticker|наклейка|graffiti|граффити|patch|нашивка|charm|брелок|pin|значок/i.test(item.name || '');
    wearEl.style.display = isNoCond ? 'none' : 'inline-flex';
    if (!isNoCond) wearEl.textContent = formatCaseSkinWearRu(item.condition, item.name);

    const rar = formatCaseSkinRarityRu(item.rarity);
    const rarEl = document.getElementById('inspect-skin-rarity');
    rarEl.textContent = rar.name;
    Object.assign(rarEl.style, { color: rar.color, borderColor: `${rar.color}80`, background: `${rar.color}15`, boxShadow: `0 0 10px ${rar.color}35` });
    document.getElementById('inspect-skin-price').innerHTML = `${parseFloat(item.price_rub) || 0} <i class="fa-solid fa-coins" style="color:#fbbf24;font-size:9px;"></i>`;

    modal.classList.add('visible');
    window.Telegram?.WebApp?.HapticFeedback?.selectionChanged?.();
};

window.closeSkinInspect = function() {
    const modal = document.getElementById('skin-inspect-modal');
    const img = document.getElementById('inspect-skin-img');
    modal?.classList.remove('visible', 'is-zoomed');
    if (img) {
        img.classList.remove('zoomed');
        setTimeout(() => { if (modal && !modal.classList.contains('visible')) { img.removeAttribute('src'); img.style.opacity = '0'; } }, 200);
    }
};

window.toggleSkinZoom = function(box) {
    const img = box?.querySelector('img');
    if (!img) return;
    document.getElementById('skin-inspect-modal')?.classList.toggle('is-zoomed', img.classList.toggle('zoomed'));
    window.Telegram?.WebApp?.HapticFeedback?.impactOccurred?.('medium');
};

window.showReplacementChoice = function(options, historyId) {
    const modal = document.getElementById('replacement-modal');
    const container = document.getElementById('replacement-options-list');
    if (!modal || !container) return;
    container.innerHTML = (options || []).map(item => {
        const r = (item.rarity || '').toLowerCase();
        const rClass = r.includes('gold') ? 'gold' : r.includes('red') ? 'red' : r.includes('pink') ? 'pink' : r.includes('purple') ? 'purple' : 'blue';
        const parts = (item.name_ru || '').split('|');
        const type = parts.length > 1 ? parts[0].trim() : '';
        const name = parts.length > 1 ? parts[1].trim() : item.name_ru;
        return `<div class="replacement-card ${rClass}" onclick="initiateReplacementConfirm(${historyId},'${item.assetid}','${(item.name_ru || '').replace(/'/g, '')}')"><div class="replacement-image-wrapper"><img src="${item.icon_url}"></div><div class="replacement-text-zone">${type ? `<div class="replacement-type">${escapeHTML(type)}</div>` : ''}<div class="replacement-name">${escapeHTML(name)}</div><div class="replacement-condition">${escapeHTML(item.condition || '-')}</div></div></div>`;
    }).join('');
    modal.classList.remove('hidden');
};

window.closeReplacementModal = () => document.getElementById('replacement-modal')?.classList.add('hidden');

window.initiateReplacementConfirm = (historyId, assetid, itemName) => {
    showShopModal({
        title: "Подтвердить выбор?",
        subtitle: `Вы выбрали "${escapeHTML(itemName)}". Трейд отправится моментально.`,
        confirmText: "ЗАБРАТЬ",
        confirmClass: "btn-yellow-modal",
        onConfirm: async (closeConfirm) => {
            const loader = document.getElementById('purchase-loader');
            loader?.classList.add('active');
            try {
                const res = await makeApiRequest('/api/v1/user/inventory/confirm_replacement', { history_id: historyId, assetid }, 'POST');
                if (res?.success) { customAlert('✅ Успешно! Проверьте Steam Трейды.'); closeConfirm(); closeReplacementModal(); closeRoulette(); }
                else { customAlert('❌ ' + (res?.message || 'Ошибка')); closeConfirm(); }
            } catch { closeConfirm(); } finally { loader?.classList.remove('active'); }
        }
    });
};

// ================================================================
// 16. АКТИВАЦИЯ КУПОНОВ
// ================================================================
window.openCouponModal = () => {
    document.getElementById('coupon-modal')?.classList.remove('hidden');
    const inp = document.getElementById('coupon-input');
    if (inp) inp.value = '';
};
window.closeCouponModal = () => document.getElementById('coupon-modal')?.classList.add('hidden');

window.pasteCoupon = async () => {
    try {
        const text = await navigator.clipboard.readText();
        const inp = document.getElementById('coupon-input');
        if (inp) inp.value = text;
        window.Telegram?.WebApp?.HapticFeedback?.selectionChanged?.();
    } catch {
        customAlert('Не удалось вставить текст. Проверьте разрешения браузера.');
    }
};

function resolveCouponCaseMeta(caseName) {
    const target = String(caseName || '').trim().toLowerCase();
    if (!target) return null;
    const sources = [
        ...(itemsCache[window.currentCategoryId || 2716312] || []),
        ...(itemsCache[2716312] || []),
        ...Object.values(AppCache.getShopAll()).flat()
    ];
    return sources.find(it => String(it?.name || '').trim().toLowerCase() === target) || null;
}

window.openCouponActivatedModal = async function({ code = '', caseName = '', message = '', bypassLock = false }) {
    document.getElementById('coupon-activated-modal')?.remove();
    lockAppScroll();

    const isCaseCoupon = Boolean(String(caseName || '').trim());
    let caseMeta = isCaseCoupon ? resolveCouponCaseMeta(caseName) : null;

    // Если кейс секретный или витрина ещё не загружалась — дотягиваем список товаров
    if (isCaseCoupon && !caseMeta) {
        try {
            const goods = await makeApiRequest('/api/v1/shop/goods?category_id=2716312', {}, 'GET', true);
            if (Array.isArray(goods) && goods.length) {
                itemsCache[2716312] = goods;
                AppCache.setShopCategory(2716312, goods);
                caseMeta = resolveCouponCaseMeta(caseName);
            }
        } catch {}
    }

    // Допроверяем bypass_lock из синхронизированных купонов, если check_code его не вернул
    let effectiveBypass = Boolean(bypassLock);
    if (isCaseCoupon && !effectiveBypass) {
        const syncedCoupons = getAvailableCouponsForCase(caseName);
        effectiveBypass = syncedCoupons.some(c => typeof c === 'object' && c.bypass_lock === true);
    }

    const cleanName = isCaseCoupon
        ? String(caseName).replace(/^(Кейс|Case)\s*\|\s*/i, '').trim()
        : 'Бонус начислен';
    const caseImg = isCaseCoupon
        ? (caseMeta?.replaced_image_url || caseMeta?.image_url || '')
        : '';

    // Предзагружаем картинку до старта анимации вылета
    if (caseImg) {
        await preloadImages([caseImg], { timeoutMs: 2500, perImageTimeoutMs: 2500 });
    }

    const cancelHaptics = typeof playIntroHaptics === 'function' ? playIntroHaptics() : () => {};

    const safeCode = escapeHTML(String(code || '').toUpperCase());
    const safeTitle = escapeHTML(cleanName);
    const safeMsg = escapeHTML(
        message || (isCaseCoupon ? 'Бесплатное открытие кейса уже доступно в магазине.' : 'Купон успешно активирован!')
    ).replace(/\n/g, '<br>');
    const safeImg = escapeHTML(caseImg);

    const heroHtml = isCaseCoupon
        ? (caseImg
            ? `<div class="ca-hero"><img src="${safeImg}" class="ca-aura-img" alt=""><img src="${safeImg}" class="ca-img" alt="${safeTitle}"></div>`
            : `<div class="ca-hero"><div class="ca-icon-aura"></div><div class="ca-icon-hero"><i class="fa-solid fa-box-open"></i></div></div>`)
        : `<div class="ca-hero"><div class="ca-icon-aura is-msg"></div><div class="ca-icon-hero is-msg"><i class="fa-solid fa-comments"></i></div></div>`;

    const bgGlowHtml = caseImg
        ? `<img src="${safeImg}" class="ca-bg-glow" alt="">`
        : `<div class="ca-bg-glow-fallback ${isCaseCoupon ? '' : 'is-msg'}"></div>`;

    let actionsHtml = '';
    if (isCaseCoupon) {
        actionsHtml = `
            <button type="button" id="ca-primary-btn" class="ca-primary-btn">
                <i class="fa-solid fa-bolt"></i> ${caseMeta ? 'Открыть кейс' : 'Перейти к кейсам'}
            </button>
            ${caseMeta ? '<button type="button" id="ca-drop-btn" class="ca-secondary-btn"><i class="fa-solid fa-eye"></i> Посмотреть дроп</button>' : ''}
        `;
    } else {
        actionsHtml = `
            <button type="button" id="ca-primary-btn" class="ca-primary-btn is-msg">
                <i class="fa-solid fa-check"></i> Отлично
            </button>
        `;
    }

    const overlay = document.createElement('div');
    overlay.id = 'coupon-activated-modal';
    overlay.className = 'ca-overlay';
    overlay.innerHTML = `<style>
        @keyframes caBgIn{0%{opacity:0}100%{opacity:1}}
        @keyframes caHeroIn{0%{opacity:0;transform:scale(0.68) translateY(30px);filter:blur(12px)}100%{opacity:1;transform:scale(1) translateY(0);filter:blur(0)}}
        @keyframes caFloat{0%,100%{transform:translateY(0)}50%{transform:translateY(-7px)}}
        @keyframes caAuraPulse{0%,100%{opacity:0.48;transform:translate(-50%,-50%) scale(0.95)}50%{opacity:0.82;transform:translate(-50%,-50%) scale(1.08)}}
        @keyframes caFadeUp{0%{opacity:0;transform:translateY(18px)}100%{opacity:1;transform:translateY(0)}}
        .ca-overlay{position:fixed;inset:0;z-index:2147483645;display:flex;align-items:center;justify-content:center;padding:calc(18px + max(env(safe-area-inset-top,0px),var(--tg-safe-area-inset-top,0px)) + var(--tg-content-safe-area-inset-top,0px)) 18px calc(18px + env(safe-area-inset-bottom,0px));box-sizing:border-box;background:rgba(6,6,10,0.94);backdrop-filter:blur(22px);-webkit-backdrop-filter:blur(22px);overflow:hidden;animation:caBgIn 0.55s ease-out forwards;transition:opacity 0.25s ease;}
        .ca-overlay.is-closing{opacity:0;}
        .ca-overlay.is-closing .ca-box{transform:scale(0.95) translateY(8px);opacity:0;transition:all 0.22s ease;}
        .ca-bg-glow{position:absolute;top:24%;left:50%;width:340px;height:340px;transform:translate(-50%,-50%);object-fit:contain;filter:blur(75px) saturate(1.9) brightness(0.42);opacity:0.75;pointer-events:none;z-index:0;}
        .ca-bg-glow-fallback{position:absolute;top:24%;left:50%;width:280px;height:280px;border-radius:50%;transform:translate(-50%,-50%);background:radial-gradient(circle,rgba(251,191,36,0.38) 0%,rgba(168,85,247,0.16) 55%,transparent 75%);filter:blur(48px);pointer-events:none;z-index:0;}
        .ca-bg-glow-fallback.is-msg{background:radial-gradient(circle,rgba(56,189,248,0.38) 0%,rgba(145,70,255,0.18) 55%,transparent 75%);}
        .ca-box{position:relative;z-index:2;width:100%;max-width:340px;max-height:100%;display:flex;flex-direction:column;align-items:center;text-align:center;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Display','Segoe UI',Roboto,sans-serif;}
        .ca-hero{position:relative;display:flex;align-items:center;justify-content:center;margin-bottom:8px;flex-shrink:0;}
        .ca-aura-img{position:absolute;top:52%;left:50%;width:190px;height:190px;object-fit:contain;filter:blur(36px) saturate(2) brightness(0.55);opacity:0.65;pointer-events:none;animation:caAuraPulse 4.6s ease-in-out infinite;}
        .ca-img{position:relative;z-index:2;width:clamp(170px,52vw,220px);height:clamp(170px,52vw,220px);max-height:30vh;object-fit:contain;filter:drop-shadow(0 16px 28px rgba(0,0,0,0.78));opacity:0;animation:caHeroIn 1.15s cubic-bezier(0.16,1,0.3,1) 0.08s forwards,caFloat 4.8s ease-in-out 1.25s infinite;}
        .ca-icon-aura{position:absolute;top:50%;left:50%;width:150px;height:150px;border-radius:50%;background:radial-gradient(circle,rgba(251,191,36,0.45) 0%,transparent 70%);filter:blur(24px);pointer-events:none;animation:caAuraPulse 4.6s ease-in-out infinite;}
        .ca-icon-aura.is-msg{background:radial-gradient(circle,rgba(56,189,248,0.45) 0%,transparent 70%);}
        .ca-icon-hero{position:relative;z-index:2;width:128px;height:128px;border-radius:30px;display:flex;align-items:center;justify-content:center;font-size:56px;color:#fbbf24;background:rgba(251,191,36,0.12);border:1px solid rgba(251,191,36,0.35);box-shadow:0 16px 32px rgba(0,0,0,0.65);opacity:0;animation:caHeroIn 1.05s cubic-bezier(0.16,1,0.3,1) 0.08s forwards,caFloat 4.8s ease-in-out 1.15s infinite;}
        .ca-icon-hero.is-msg{color:#38bdf8;background:rgba(56,189,248,0.12);border-color:rgba(56,189,248,0.38);}
        .ca-badges{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:6px;margin-bottom:6px;flex-shrink:0;opacity:0;animation:caFadeUp 0.72s cubic-bezier(0.16,1,0.3,1) 0.32s forwards;}
        .ca-kicker{font-size:9px;font-weight:800;letter-spacing:1.1px;text-transform:uppercase;color:#4ade80;background:rgba(74,222,128,0.1);border:1px solid rgba(74,222,128,0.32);padding:3px 10px;border-radius:999px;display:inline-flex;align-items:center;gap:4px;}
        .ca-kicker.is-bypass{color:#fbbf24;background:rgba(251,191,36,0.1);border-color:rgba(251,191,36,0.34);}
        .ca-kicker.is-code{color:#d4d4d8;background:rgba(255,255,255,0.07);border-color:rgba(255,255,255,0.16);letter-spacing:0.6px;}
        .ca-title{font-size:21px;font-weight:900;letter-spacing:-0.2px;margin:0 0 12px;line-height:1.15;flex-shrink:0;background:linear-gradient(180deg,#ffffff 0%,#d4d4d8 100%);-webkit-background-clip:text;color:transparent;opacity:0;animation:caFadeUp 0.78s cubic-bezier(0.16,1,0.3,1) 0.48s forwards;}
        .ca-text-card{width:100%;max-height:26vh;overflow-y:auto;-webkit-overflow-scrolling:touch;background:linear-gradient(180deg,rgba(255,255,255,0.055) 0%,rgba(255,255,255,0.02) 100%);border:1px solid rgba(255,255,255,0.09);border-top-color:rgba(255,255,255,0.16);border-radius:16px;padding:13px 15px;margin-bottom:14px;font-size:12.5px;line-height:1.55;color:#e4e4e7;text-align:center;box-sizing:border-box;word-break:break-word;box-shadow:0 12px 30px rgba(0,0,0,0.38);opacity:0;animation:caFadeUp 0.85s cubic-bezier(0.16,1,0.3,1) 0.64s forwards;}
        .ca-text-card::-webkit-scrollbar{width:3px;}
        .ca-text-card::-webkit-scrollbar-thumb{background:rgba(255,255,255,0.18);border-radius:3px;}
        .ca-actions{display:flex;flex-direction:column;gap:8px;width:100%;flex-shrink:0;opacity:0;animation:caFadeUp 0.85s cubic-bezier(0.16,1,0.3,1) 0.82s forwards;}
        .ca-primary-btn{width:100%;padding:12px 16px;border-radius:13px;background:linear-gradient(135deg,#ffe047 0%,#ffaa00 100%);border:1px solid rgba(254,240,138,0.65);color:#000;font-size:12px;font-weight:900;text-transform:uppercase;letter-spacing:0.4px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:7px;box-shadow:0 8px 24px rgba(255,170,0,0.32);transition:transform 0.15s ease;}
        .ca-primary-btn.is-msg{background:linear-gradient(135deg,#38bdf8 0%,#6366f1 100%);border-color:rgba(186,230,253,0.55);color:#fff;box-shadow:0 8px 24px rgba(56,189,248,0.28);}
        .ca-primary-btn:active,.ca-secondary-btn:active{transform:scale(0.96);}
        .ca-secondary-btn{width:100%;padding:10px 16px;border-radius:12px;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.16);color:#fff;font-size:11.5px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);transition:transform 0.15s ease;}
        .ca-close-btn{background:transparent;border:none;color:#71717a;font-size:10.5px;font-weight:600;padding:8px 14px 4px;margin-top:2px;cursor:pointer;flex-shrink:0;opacity:0;animation:caFadeUp 0.75s ease 0.98s forwards;}
        body.desktop-mode .ca-box{max-width:94%;}
        body.desktop-mode .ca-img{width:205px;height:205px;max-height:28vh;}
        body.desktop-mode .ca-aura-img{width:215px;height:215px;}
        @media (min-width: 768px){
            .ca-box{max-width:440px;}
            .ca-img{width:235px;height:235px;max-height:32vh;}
            .ca-aura-img{width:245px;height:245px;}
            .ca-title{font-size:22px;}
        }
    </style>
    ${bgGlowHtml}
    <div class="ca-box">
        ${heroHtml}
        <div class="ca-badges">
            <span class="ca-kicker"><i class="fa-solid fa-check"></i> Купон активирован</span>
            ${effectiveBypass ? '<span class="ca-kicker is-bypass"><i class="fa-solid fa-bolt"></i> Без условий</span>' : ''}
            ${safeCode ? `<span class="ca-kicker is-code"><i class="fa-solid fa-ticket-simple" style="color:#fbbf24;"></i> ${safeCode}</span>` : ''}
        </div>
        <div class="ca-title">${safeTitle}</div>
        <div class="ca-text-card ci-text-card">${safeMsg}</div>
        <div class="ca-actions">${actionsHtml}</div>
        ${isCaseCoupon ? '<button type="button" id="ca-close-btn" class="ca-close-btn">Закрыть</button>' : ''}
    </div>`;

    document.body.appendChild(overlay);

    let isClosed = false;
    const cleanup = (afterClose = null) => {
        if (isClosed) return;
        isClosed = true;
        cancelHaptics();
        overlay.classList.add('is-closing');
        unlockAppScroll();
        setTimeout(() => {
            overlay.remove();
            if (typeof afterClose === 'function') afterClose();
        }, 220);
    };

    overlay.querySelector('#ca-primary-btn')?.addEventListener('click', () => {
        window.Telegram?.WebApp?.HapticFeedback?.impactOccurred?.('light');
        if (!isCaseCoupon) return cleanup();

        cleanup(() => {
            document.querySelector('.toggle-option[data-target="view-shop"]')?.click();
            if (caseMeta && typeof window.openCase === 'function') {
                const origPrice = parseFloat(caseMeta.price) || 0;
                window.openCase(caseMeta.id, origPrice, caseMeta.name, caseMeta.image_url || '', 'coins');
            } else {
                const shopEl = document.getElementById('view-shop') || document.getElementById('shop-grid');
                shopEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        });
    });

    overlay.querySelector('#ca-drop-btn')?.addEventListener('click', () => {
        window.Telegram?.WebApp?.HapticFeedback?.impactOccurred?.('light');
        cleanup(() => {
            if (!caseMeta || typeof window.openCaseContents !== 'function') return;
            const origPrice = parseFloat(caseMeta.price) || 0;
            const score = userData.trust_score !== undefined ? parseFloat(userData.trust_score) : 30.0;
            const trustMultiplier = score < 30 ? 3 : (score >= 70 ? 1 : 2);
            const contentsPrice = origPrice === 9999 ? null : origPrice * trustMultiplier;
            window.openCaseContents(null, caseMeta.name, contentsPrice);
        });
    });

    overlay.querySelector('#ca-close-btn')?.addEventListener('click', () => cleanup());
    overlay.onclick = (e) => { if (e.target === overlay) cleanup(); };
};

window.activateCouponSubmit = async () => {
    const inp = document.getElementById('coupon-input');
    const code = (inp?.value || '').trim();
    if (!code) return customAlert('Введите промокод!');

    const btn = document.getElementById('activate-coupon-btn');
    const orig = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Проверка...'; }

    try {
        const res = await makeApiRequest('/api/cs/check_code', { code }, 'POST');
        if (res?.valid) {
            closeCouponModal();

            if (res.target_case_name) {
                window.activeFreeCases.push({
                    code,
                    target_case_name: res.target_case_name,
                    bypass_lock: Boolean(res.bypass_lock),
                    assigned_to: getMyUserIdStr(),
                    activated_by_ids: [getMyUserIdStr()],
                    used_by_ids: []
                });

                await syncMyPromos();
                resetCasesCache();

                document.querySelector('.toggle-option[data-target="view-shop"]')?.click();
                if (window.currentCategoryId && itemsCache[window.currentCategoryId]) {
                    renderItems(itemsCache[window.currentCategoryId]);
                }
                await loadCategory(window.currentCategoryId || 2716312);

                await window.openCouponActivatedModal({
                    code,
                    caseName: res.target_case_name,
                    message: res.message,
                    bypassLock: Boolean(res.bypass_lock)
                });
            } else {
                // Купоны без кейса (например CP-FM- на сообщения)
                refreshDataSilently(true);
                await window.openCouponActivatedModal({
                    code,
                    caseName: '',
                    message: res.message,
                    bypassLock: false
                });
            }
        } else {
            window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('error');
            customAlert('❌ ' + (res?.message || 'Неверный код'));
        }
    } catch (e) {
        console.error('Ошибка активации:', e);
    } finally {
        if (btn) { btn.disabled = false; btn.innerHTML = orig; }
    }
};
// ================================================================
// ЧАСТЬ 4: АПГРЕЙД КЕЙСОВ, P2P, SWAP, ТРАСТ, РАСПИСАНИЕ, FAQ, СТАРТ
// ================================================================

// ================================================================
// 17. АПГРЕЙД КЕЙСОВ (ЛЕСЕНКА ИСПЫТАНИЙ)
// ================================================================
window._upgradeActionLock = false;

function getUpgradeRuleForCase(caseName) {
    return window.caseUpgradeRulesMap?.[String(caseName || '').trim().toLowerCase()] || null;
}

function formatUpgradeSourceRu(src) {
    return src === 'twitch' ? 'Twitch' : (src === 'telegram' ? 'Telegram' : 'Twitch + Telegram');
}

function formatUpgradePeriodRu(period) {
    return ({ day: 'за 24 ч', week: 'за 7 дн', month: 'за 30 дн', global: 'без срока' })[period] || '';
}

function cleanUpgradeCaseName(name) {
    return String(name || '').replace(/^(Кейс|Case)\s*\|\s*/i, '').trim();
}

function findCaseImageByTag(caseTag) {
    const target = String(caseTag || '').trim().toLowerCase();
    if (!target) return '';
    const sources = [
        ...(itemsCache[window.currentCategoryId || 2716312] || []),
        ...Object.values(AppCache.getShopAll()).flat()
    ];
    const found = sources.find(it => String(it?.name || '').trim().toLowerCase() === target);
    return found ? (found.replaced_image_url || found.image_url || '') : '';
}

function closeUpgradeOverlay(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.remove('visible');
    setTimeout(() => el.remove(), 180);
}

function createRflUpgradeModal(id, innerHtml) {
    document.getElementById(id)?.remove();
    const overlay = document.createElement('div');
    overlay.id = id;
    overlay.className = 'rfl-upg-modal';
    overlay.innerHTML = `<div class="rfl-upg-box">${innerHtml}</div>`;
    overlay.onclick = (e) => { if (e.target === overlay) closeUpgradeOverlay(id); };
    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('visible'));
    return overlay;
}

function openCaseUpgradeChoiceModal(opts) {
    const curClean = escapeHTML(cleanUpgradeCaseName(opts.name));
    const tgtClean = escapeHTML(cleanUpgradeCaseName(opts.rule.target_case_tag));
    const curImg = opts.imageUrl || findCaseImageByTag(opts.name);
    const tgtImg = findCaseImageByTag(opts.rule.target_case_tag) || curImg;
    const srcText = escapeHTML(formatUpgradeSourceRu(opts.rule.msg_source));
    const periodText = escapeHTML(formatUpgradePeriodRu(opts.rule.period) || 'без срока');
    const priceTag = opts.isFreeOpen
        ? '<span style="color:#4ade80;">Бесплатно</span>'
        : `${opts.displayPrice} ${opts.currency === 'coins' ? '<i class="fa-solid fa-coins" style="color:#fbbf24;font-size:11px;"></i>' : '🎟️'}`;

    const modal = createRflUpgradeModal('case-upgrade-choice-modal', `
        <div class="rfl-modal-icon"><i class="fa-solid fa-angles-up"></i></div>
        <div class="rfl-modal-head">Улучшение кейса</div>
        <div class="rfl-modal-sub">Открой сразу или прокачай до кейса выше</div>
        <div class="rfl-upg-route">
            <div class="rfl-upg-case-tile"><span class="rfl-upg-case-tag">Сейчас</span>${curImg ? `<img class="rfl-upg-case-img" src="${escapeHTML(curImg)}" alt="">` : '<i class="fa-solid fa-box-open" style="font-size:32px;color:#a1a1aa;margin:16px 0;"></i>'}<div class="rfl-upg-case-name">${curClean}</div></div>
            <div class="rfl-upg-arrow"><i class="fa-solid fa-arrow-right"></i></div>
            <div class="rfl-upg-case-tile is-target"><span class="rfl-upg-case-tag">После апгрейда</span>${tgtImg ? `<img class="rfl-upg-case-img" src="${escapeHTML(tgtImg)}" alt="">` : '<i class="fa-solid fa-gift" style="font-size:32px;color:#d8b4fe;margin:16px 0;"></i>'}<div class="rfl-upg-case-name">${tgtClean}</div></div>
        </div>
        <div class="rfl-stats-card" style="width:100%;">
            <div class="rfl-stats-row" style="display:grid;grid-template-columns:1fr auto 1fr auto 1fr;align-items:stretch;width:100%;">
                <div class="rfl-stat-col" style="justify-content:center;gap:4px;min-width:0;"><div class="rfl-stat-lbl" style="line-height:1;">Цель</div><div class="rfl-stat-val" style="color:#fbbf24;font-size:13px;white-space:nowrap;">+${opts.rule.target_count}</div></div>
                <div class="rfl-stat-divider" style="align-self:center;"></div>
                <div class="rfl-stat-col" style="justify-content:center;gap:4px;min-width:0;"><div class="rfl-stat-lbl" style="line-height:1;">Срок</div><div class="rfl-stat-val" style="color:#d8b4fe;font-size:13px;white-space:nowrap;">${periodText}</div></div>
                <div class="rfl-stat-divider" style="align-self:center;"></div>
                <div class="rfl-stat-col" style="justify-content:center;gap:4px;min-width:0;"><div class="rfl-stat-lbl" style="line-height:1;">Вход</div><div class="rfl-stat-val" style="color:#fff;font-size:13px;white-space:nowrap;">${priceTag}</div></div>
            </div>
            <div class="rfl-upg-hint" style="color:#f4f4f5;background:rgba(255,255,255,0.06);border-color:rgba(255,255,255,0.12);">Напиши <b style="color:#fff;">+${opts.rule.target_count}</b> сообщений (${srcText}, ${periodText}), чтобы получить <b style="color:#fbbf24;">${tgtClean}</b>.<div style="margin-top:6px;font-weight:700;color:#fff;">Отказаться и забрать текущий кейс можно в любой момент.</div></div>
        </div>
        <div class="rfl-upg-actions">
            <button type="button" id="rfl-choice-upgrade-btn" class="rfl-upg-btn-primary"><i class="fa-solid fa-bolt"></i> Улучшить до «${tgtClean}»</button>
            <button type="button" id="rfl-choice-open-btn" class="rfl-upg-btn-gold"><i class="fa-solid fa-box-open"></i> Открыть «${curClean}» сразу</button>
        </div>
        <button type="button" class="rfl-close-btn" id="rfl-choice-cancel-btn">Закрыть</button>
    `);

    modal.querySelector('#rfl-choice-cancel-btn').onclick = () => closeUpgradeOverlay('case-upgrade-choice-modal');
    modal.querySelector('#rfl-choice-open-btn').onclick = () => {
        closeUpgradeOverlay('case-upgrade-choice-modal');
        window.openCase(opts.id, opts.price, opts.name, opts.imageUrl, opts.currency, true);
    };
    modal.querySelector('#rfl-choice-upgrade-btn').onclick = () => {
        closeUpgradeOverlay('case-upgrade-choice-modal');
        startCaseUpgradeChallenge({
            item_id: opts.id, price: opts.price, title: opts.name, image_url: opts.imageUrl,
            currency: opts.currency, coupon_code: opts.activeCoupon,
            is_free_open: opts.isFreeOpen, active_coupon_obj: opts.activeCouponObj
        });
    };
}

window.openCaseUpgradeModal = function() {
    const upg = window.activeCaseUpgrade;
    if (!upg || !['active', 'ready'].includes(upg.status)) {
        closeUpgradeOverlay('case-upgrade-manage-modal');
        return;
    }

    const done = Math.max(0, Number(upg.progress || 0));
    const target = Math.max(1, Number(upg.target_count || 1));
    const isExpired = Boolean(
        upg.status !== 'ready' && (
            upg.is_expired ||
            (upg.expires_at && new Date(upg.expires_at) <= Date.now())
        )
    );
    const isDone = upg.status === 'ready' || (!isExpired && done >= target);
    const pct = Math.min(100, Math.round((done / target) * 100));
    const curClean = escapeHTML(cleanUpgradeCaseName(upg.current_case_tag));
    const tgtClean = escapeHTML(cleanUpgradeCaseName(upg.target_case_tag));
    const curImg = findCaseImageByTag(upg.current_case_tag);
    const tgtImg = findCaseImageByTag(upg.target_case_tag) || curImg;
    const srcText = escapeHTML(formatUpgradeSourceRu(upg.msg_source));

    let deadlineText = 'Без срока', deadlineColor = '#d8b4fe';
    if (upg.expires_at) {
        const diffMs = new Date(upg.expires_at) - Date.now();
        if (diffMs <= 0) { deadlineText = 'Время вышло'; deadlineColor = '#ff453a'; }
        else {
            const hrs = Math.floor(diffMs / 3600000), mins = Math.floor((diffMs % 3600000) / 60000);
            deadlineText = hrs > 24 ? `${Math.floor(hrs / 24)}д ${hrs % 24}ч` : `${hrs}ч ${mins}м`;
        }
    }

    const modal = createRflUpgradeModal('case-upgrade-manage-modal', `
        <div class="rfl-modal-icon" style="${isDone ? 'color:#4ade80;filter:drop-shadow(0 0 12px rgba(74,222,128,0.6));' : ''}"><i class="fa-solid ${isDone ? 'fa-circle-check' : 'fa-angles-up'}"></i></div>
        <div class="rfl-modal-head">${isDone ? 'Улучшение готово' : (isExpired ? 'Время испытания вышло' : `Апгрейд кейса · Шаг ${upg.step_level || 1}`)}</div>
        <div class="rfl-modal-sub">${isDone ? 'Задание выполнено — забирай улучшенный кейс' : (isExpired ? 'Твой кейс никуда не пропал — открой его ниже' : `Общайся в ${srcText}, чтобы забрать кейс выше`)}</div>
        <div class="rfl-upg-route">
            <div class="rfl-upg-case-tile"><span class="rfl-upg-case-tag">Текущий</span>${curImg ? `<img class="rfl-upg-case-img" src="${escapeHTML(curImg)}" alt="">` : '<i class="fa-solid fa-box-open" style="font-size:32px;color:#a1a1aa;margin:16px 0;"></i>'}<div class="rfl-upg-case-name">${curClean}</div></div>
            <div class="rfl-upg-arrow"><i class="fa-solid fa-arrow-right"></i></div>
            <div class="rfl-upg-case-tile ${isDone ? 'is-ready' : 'is-target'}"><span class="rfl-upg-case-tag">${isDone ? 'Готово' : 'Цель'}</span>${tgtImg ? `<img class="rfl-upg-case-img" src="${escapeHTML(tgtImg)}" alt="">` : '<i class="fa-solid fa-gift" style="font-size:32px;color:#d8b4fe;margin:16px 0;"></i>'}<div class="rfl-upg-case-name">${tgtClean}</div></div>
        </div>
        <div class="rfl-stats-card" style="width:100%;">
            <div class="rfl-stats-row">
                <div class="rfl-stat-col"><div class="rfl-stat-lbl">Этап</div><div class="rfl-stat-val" style="color:#fff;">Шаг ${upg.step_level || 1}</div></div>
                <div class="rfl-stat-divider"></div>
                <div class="rfl-stat-col"><div class="rfl-stat-lbl">Осталось времени</div><div class="rfl-stat-val" style="color:${deadlineColor};font-size:13px;">${deadlineText}</div></div>
            </div>
            <div class="rfl-upg-progress-wrap">
                <div class="rfl-upg-progress-head"><span>Сообщения (${srcText})</span><span style="color:${isDone ? '#4ade80' : '#fbbf24'};">${Math.min(done, target)} / ${target}</span></div>
                <div class="rfl-upg-progress-track"><div class="rfl-upg-progress-fill ${isDone ? 'is-ready' : ''}" style="width:${pct}%;"></div></div>
            </div>
        </div>
        <div class="rfl-upg-actions">
            ${isDone ? `<button type="button" id="rfl-upg-claim-btn" class="rfl-upg-btn-success"><i class="fa-solid fa-bolt"></i> Забрать «${tgtClean}»</button>` : (upg.can_simulate ? `<button type="button" id="rfl-upg-admin-btn" class="rfl-upg-btn-admin"><i class="fa-solid fa-flask"></i> [ADMIN] Выполнить</button>` : '')}
            <button type="button" id="rfl-upg-open-current-btn" class="rfl-upg-btn-gold"><i class="fa-solid fa-box-open"></i> Открыть «${curClean}»</button>
        </div>
        <button type="button" class="rfl-close-btn" id="rfl-upg-close-btn">Закрыть</button>
    `);

    modal.querySelector('#rfl-upg-close-btn').onclick = () => closeUpgradeOverlay('case-upgrade-manage-modal');
    modal.querySelector('#rfl-upg-claim-btn')?.addEventListener('click', function() {
        this.disabled = true; closeUpgradeOverlay('case-upgrade-manage-modal'); window.claimCaseUpgradeStep();
    });
    modal.querySelector('#rfl-upg-admin-btn')?.addEventListener('click', function() {
        this.disabled = true; window.adminSimulateUpgradeComplete();
    });
    modal.querySelector('#rfl-upg-open-current-btn').onclick = () => {
        closeUpgradeOverlay('case-upgrade-manage-modal');
        window.openCurrentUpgradingCase(false);
    };
};

function openUpgradeStepSuccessModal(res) {
    const newName = escapeHTML(cleanUpgradeCaseName(res.upgraded_case_tag));
    const nextTgt = escapeHTML(cleanUpgradeCaseName(res.next_rule.target_case_tag));
    const curImg = findCaseImageByTag(res.upgraded_case_tag);
    const nextImg = findCaseImageByTag(res.next_rule.target_case_tag) || curImg;
    const srcText = escapeHTML(formatUpgradeSourceRu(res.next_rule.msg_source));
    const periodText = escapeHTML(formatUpgradePeriodRu(res.next_rule.period) || 'без срока');

    const modal = createRflUpgradeModal('case-upgrade-next-modal', `
        <div class="rfl-modal-icon" style="color:#4ade80;filter:drop-shadow(0 0 12px rgba(74,222,128,0.6));"><i class="fa-solid fa-circle-check"></i></div>
        <div class="rfl-modal-head">Кейс улучшен!</div>
        <div class="rfl-modal-sub">Открой «${newName}» сейчас или иди выше по лесенке</div>
        <div class="rfl-upg-route">
            <div class="rfl-upg-case-tile is-ready"><span class="rfl-upg-case-tag">Получен</span>${curImg ? `<img class="rfl-upg-case-img" src="${escapeHTML(curImg)}" alt="">` : ''}<div class="rfl-upg-case-name">${newName}</div></div>
            <div class="rfl-upg-arrow"><i class="fa-solid fa-arrow-right"></i></div>
            <div class="rfl-upg-case-tile is-target"><span class="rfl-upg-case-tag">Следующий шаг</span>${nextImg ? `<img class="rfl-upg-case-img" src="${escapeHTML(nextImg)}" alt="">` : ''}<div class="rfl-upg-case-name">${nextTgt}</div></div>
        </div>
        <div class="rfl-stats-card" style="width:100%;"><div class="rfl-stats-row"><div class="rfl-stat-col"><div class="rfl-stat-lbl">Цель (${srcText})</div><div class="rfl-stat-val" style="color:#fbbf24;">+${res.next_rule.target_count}</div></div><div class="rfl-stat-divider"></div><div class="rfl-stat-col"><div class="rfl-stat-lbl">Срок</div><div class="rfl-stat-val" style="color:#d8b4fe;font-size:12.5px;">${periodText}</div></div></div></div>
        <div class="rfl-upg-actions">
            <button type="button" id="rfl-next-ladder-btn" class="rfl-upg-btn-primary"><i class="fa-solid fa-bolt"></i> Апнуть до «${nextTgt}»</button>
            <button type="button" id="rfl-next-open-btn" class="rfl-upg-btn-success"><i class="fa-solid fa-box-open"></i> Открыть «${newName}»</button>
        </div>
        <button type="button" class="rfl-close-btn" id="rfl-next-close-btn">Решить позже</button>
    `);

    modal.querySelector('#rfl-next-close-btn').onclick = () => closeUpgradeOverlay('case-upgrade-next-modal');
    modal.querySelector('#rfl-next-ladder-btn').onclick = async () => { closeUpgradeOverlay('case-upgrade-next-modal'); await continueUpgradeLadder(); };
    modal.querySelector('#rfl-next-open-btn').onclick = async () => { closeUpgradeOverlay('case-upgrade-next-modal'); await window.openCurrentUpgradingCase(true); };
}

function openConfirmCurrentUpgradeModal(caseTag, onConfirm) {
    const curClean = escapeHTML(cleanUpgradeCaseName(caseTag));
    const curImg = findCaseImageByTag(caseTag);
    const modal = createRflUpgradeModal('case-upgrade-confirm-modal', `
        <div class="rfl-modal-icon" style="color:#fbbf24;"><i class="fa-solid fa-box-open"></i></div>
        <div class="rfl-modal-head">Открыть «${curClean}»?</div>
        <div class="rfl-modal-sub">Текущее испытание апгрейда отменится</div>
        ${curImg ? `<img class="rfl-upg-case-img" src="${escapeHTML(curImg)}" style="width:88px;height:88px;margin-bottom:10px;" alt="">` : ''}
        <div class="rfl-stats-card" style="width:100%;"><div class="rfl-upg-hint" style="margin-top:0;border:none;background:transparent;padding:0;text-align:center;">Прогресс текущего шага сбросится, и ты сразу откроешь <b style="color:#fff;">${curClean}</b>, который уже на руках.</div></div>
        <div class="rfl-upg-actions"><button type="button" id="rfl-confirm-open-now" class="rfl-upg-btn-gold"><i class="fa-solid fa-bolt"></i> Открыть сейчас</button></div>
        <button type="button" class="rfl-close-btn" id="rfl-confirm-cancel">Отмена</button>
    `);
    modal.querySelector('#rfl-confirm-cancel').onclick = () => closeUpgradeOverlay('case-upgrade-confirm-modal');
    modal.querySelector('#rfl-confirm-open-now').onclick = () => { closeUpgradeOverlay('case-upgrade-confirm-modal'); onConfirm(); };
}

function showUpgradeActionError(err, title = 'Ошибка апгрейда') {
    const locks = ['Activity Lock', 'Trust Lock', 'Global Lock', 'Security Block', 'USER_BANNED', 'Bot Auth Required'];
    const msg = err?.message || 'Не удалось выполнить действие.';
    if (locks.includes(msg)) return;
    if (msg === 'Cooldown active') {
        window.showCaseErrorModal('Слишком быстро', 'Подожди пару секунд и попробуй снова.', '#fbbf24', 'fa-solid fa-hourglass-half');
    } else {
        window.showCaseErrorModal(title, msg, '#ff453a', 'fa-solid fa-circle-exclamation');
    }
}

async function startCaseUpgradeChallenge(opts) {
    if (window._upgradeActionLock) return;
    window._upgradeActionLock = true;
    const loader = document.getElementById('purchase-loader');
    if (loader) { loader.querySelector('.loader-text').innerText = 'Запускаем испытание...'; loader.classList.add('active'); }
    try {
        const res = await makeApiRequest('/api/v1/cases/upgrade/start', {
            item_id: opts.item_id, price: opts.price, title: opts.title,
            image_url: opts.image_url, currency: opts.currency, coupon_code: opts.coupon_code || null
        }, 'POST', true);
        if (res?.upgrade) {
            window.activeCaseUpgrade = res.upgrade;
            if (opts.is_free_open) {
                const idx = window.activeFreeCases.findIndex(c => {
                    if (opts.active_coupon_obj && c === opts.active_coupon_obj) return true;
                    if (c && typeof c === 'object') return (c.target_case_name || '').trim().toLowerCase() === (opts.title || '').trim().toLowerCase();
                    return typeof c === 'string' && c.trim().toLowerCase() === (opts.title || '').trim().toLowerCase();
                });
                if (idx > -1) window.activeFreeCases.splice(idx, 1);
            } else if (typeof checkBalance === 'function') {
                checkBalance(true, true);
            }
            syncUpgradeStateToCache(window.activeCaseUpgrade);
            resetCasesCache();
            renderActiveUpgradeBanner();
            window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('success');
        }
    } catch (err) {
        showUpgradeActionError(err, 'Не удалось запустить апгрейд');
        if (opts.is_free_open) syncMyPromos();
    } finally {
        window._upgradeActionLock = false;
        loader?.classList.remove('active');
    }
}

function renderActiveUpgradeBanner() {
    document.getElementById('active-case-upgrade-banner')?.remove();
    if (window.currentCategoryId && itemsCache[window.currentCategoryId]) renderItems(itemsCache[window.currentCategoryId]);
}

window.adminSimulateUpgradeComplete = async function() {
    if (window._upgradeActionLock) return;
    window._upgradeActionLock = true;
    try {
        const res = await makeApiRequest('/api/v1/admin/cases/upgrade/simulate_complete', {}, 'POST', true);
        if (res?.upgrade) {
            window.activeCaseUpgrade = res.upgrade;
            syncUpgradeStateToCache(window.activeCaseUpgrade);
            renderActiveUpgradeBanner();
            if (document.getElementById('case-upgrade-manage-modal')) window.openCaseUpgradeModal();
            window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('success');
        }
    } catch (err) {
        showUpgradeActionError(err, 'Ошибка симуляции');
    } finally { window._upgradeActionLock = false; }
};

window.claimCaseUpgradeStep = async function() {
    if (window._upgradeActionLock) return;
    window._upgradeActionLock = true;
    const loader = document.getElementById('purchase-loader');
    if (loader) { loader.querySelector('.loader-text').innerText = 'Улучшаем кейс...'; loader.classList.add('active'); }
    try {
        const res = await makeApiRequest('/api/v1/cases/upgrade/advance', {}, 'POST', true);
        window.activeCaseUpgrade = res.upgrade || null;
        syncUpgradeStateToCache(window.activeCaseUpgrade);
        resetCasesCache();
        renderActiveUpgradeBanner();
        window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('success');
        window._upgradeActionLock = false;
        if (res.next_rule?.enabled && res.next_rule.target_case_tag) openUpgradeStepSuccessModal(res);
        else await window.openCurrentUpgradingCase(true);
    } catch (err) {
        window._upgradeActionLock = false;
        showUpgradeActionError(err, 'Не удалось улучшить кейс');
        refreshDataSilently(true);
    } finally { loader?.classList.remove('active'); }
};

async function continueUpgradeLadder() {
    if (window._upgradeActionLock) return;
    window._upgradeActionLock = true;
    const loader = document.getElementById('purchase-loader');
    if (loader) { loader.querySelector('.loader-text').innerText = 'Запускаем следующий шаг...'; loader.classList.add('active'); }
    try {
        const res = await makeApiRequest('/api/v1/cases/upgrade/next_step', {}, 'POST', true);
        if (res?.upgrade) {
            window.activeCaseUpgrade = res.upgrade;
            syncUpgradeStateToCache(window.activeCaseUpgrade);
            resetCasesCache();
            renderActiveUpgradeBanner();
            window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('success');
        }
    } catch (err) {
        showUpgradeActionError(err, 'Не удалось запустить шаг');
        refreshDataSilently(true);
    } finally { window._upgradeActionLock = false; loader?.classList.remove('active'); }
}

window.openCurrentUpgradingCase = async function(skipConfirm = false) {
    const upg = window.activeCaseUpgrade;
    if (!upg || window._upgradeActionLock) return;

    const doOpen = async () => {
        if (window._upgradeActionLock) return;
        window._upgradeActionLock = true;
        const loader = document.getElementById('purchase-loader');
        if (loader) { loader.querySelector('.loader-text').innerText = 'Крутим барабан...'; loader.classList.add('active'); }
        try {
            const caseTag = upg.current_case_tag, paidCurrency = upg.paid_currency;
            const isUpgraded = String(upg.current_case_tag || '').trim().toLowerCase() !== String(upg.original_case_tag || '').trim().toLowerCase();
            const [contentsResp, resData] = await Promise.all([
                makeApiRequest(`/api/v1/shop/case_contents?case_name=${encodeURIComponent(caseTag)}`, {}, 'GET', true).catch(() => []),
                makeApiRequest('/api/v1/cases/upgrade/open_current', {}, 'POST', true)
            ]);
            window.activeCaseUpgrade = null;
            syncUpgradeStateToCache(null);
            resetCasesCache();
            renderActiveUpgradeBanner();
            window._needsShopRerenderAfterRoulette = true;

            const winner = resData?.winner || { name: 'Ошибка', image_url: '', rarity: 'common' };
            const pool = (Array.isArray(contentsResp) && contentsResp.length) ? contentsResp : [winner];

            await preloadRouletteSkins(pool, winner, loader?.querySelector('.loader-text'));

            const strip = Array.from({ length: 80 }, () => pool[Math.floor(Math.random() * pool.length)]);
            strip[60] = winner;
            launchRoulette(strip, winner, resData.messages || [], resData.lacky || 0, caseTag, resData.max_lacky || 5, paidCurrency === 'coupon' || isUpgraded, 0);
        } catch (err) {
            showUpgradeActionError(err, 'Не удалось открыть кейс');
            refreshDataSilently(true);
        } finally {
            window._upgradeActionLock = false;
            loader?.classList.remove('active');
        }
    };
    if (skipConfirm) return doOpen();
    openConfirmCurrentUpgradeModal(upg.current_case_tag, doOpen);
};

// ================================================================
// 18. P2P TRADE-IN ОБМЕН
// ================================================================
window.openP2PModal = async () => {
    const score = userData.trust_score !== undefined ? parseFloat(userData.trust_score) : 30.0;
    if (score < 40) {
        const left = Math.max(0, 40 - score).toFixed(1);
        const pct = Math.min(100, Math.max(0, (score / 40) * 100));
        const overlay = document.createElement('div');
        overlay.className = 'p2p-special-overlay';
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.8);z-index:2147483647;display:flex;align-items:center;justify-content:center;backdrop-filter:blur(5px);opacity:0;transition:opacity 0.2s;';
        overlay.innerHTML = `<div style="padding:24px 20px;width:85%;max-width:340px;background:#1c1c1e;border-radius:16px;border:1px solid rgba(255,149,0,0.4);text-align:center;box-shadow:0 10px 40px rgba(0,0,0,0.8);display:flex;flex-direction:column;gap:16px;">
            <div style="font-size:44px;color:#ff9500;line-height:1;"><i class="fa-solid fa-lock"></i></div>
            <div style="font-size:18px;font-weight:900;color:#fff;text-transform:uppercase;">Нужен траст</div>
            <div style="font-size:12px;color:#ccc;line-height:1.4;">Обмен кейсов доступен только при <b style="color:#fff;">Траст-факторе от 40 баллов</b>.</div>
            <div style="width:100%;background:rgba(255,255,255,0.03);border-radius:10px;padding:12px;box-sizing:border-box;border:1px solid rgba(255,255,255,0.05);"><div style="display:flex;justify-content:space-between;font-size:11px;font-weight:800;color:#fff;margin-bottom:8px;font-family:'SF Mono',monospace;"><span style="color:#aaa;">${score.toFixed(1)}</span><span style="color:#ff9500;font-size:10px;text-transform:uppercase;">Осталось: ${left}</span><span style="color:#aaa;">40.0</span></div><div style="width:100%;height:8px;border-radius:4px;background:rgba(0,0,0,0.6);overflow:hidden;"><div style="height:100%;width:${pct}%;background:linear-gradient(90deg,#ff3b30,#ff9500);border-radius:4px;"></div></div></div>
            <div style="font-size:10px;color:#666;line-height:1.3;">Прояви немного активности на стримах и в чате, чтобы разблокировать функцию.</div>
            <div style="display:flex;flex-direction:column;gap:8px;">
                <button onclick="window.open('https://www.twitch.tv/hatelove_ttv','_blank')" style="width:100%;padding:14px;font-size:13px;background:#9146ff;color:#fff;border:none;border-radius:12px;font-weight:800;cursor:pointer;text-transform:uppercase;display:flex;align-items:center;justify-content:center;gap:8px;"><i class="fa-brands fa-twitch"></i> Перейти на Twitch</button>
                <button onclick="window.Telegram?.WebApp?.openTelegramLink?Telegram.WebApp.openTelegramLink('https://t.me/hatelovettv'):window.open('https://t.me/hatelovettv','_blank')" style="width:100%;padding:14px;font-size:13px;background:#2AABEE;color:#fff;border:none;border-radius:12px;font-weight:800;cursor:pointer;text-transform:uppercase;display:flex;align-items:center;justify-content:center;gap:8px;"><i class="fa-brands fa-telegram"></i> Чат Telegram</button>
                <button onclick="const o=this.closest('.p2p-special-overlay');o.style.opacity='0';setTimeout(()=>o.remove(),200);" style="width:100%;padding:14px;font-size:13px;background:rgba(255,255,255,0.05);color:#aaa;border:none;border-radius:12px;font-weight:700;cursor:pointer;text-transform:uppercase;">Назад</button>
            </div>
        </div>`;
        document.body.appendChild(overlay);
        requestAnimationFrame(() => { overlay.style.opacity = '1'; });
        return;
    }

    document.getElementById('p2p-modal')?.classList.remove('hidden');
    document.getElementById('p2p-quantity').value = 1;
    document.getElementById('p2p-total').innerText = '0';
    const select = document.getElementById('p2p-case-select');
    select.innerHTML = '<option value="">Загрузка...</option>';
    try {
        cachedP2PCases = await makeApiRequest('/api/v1/p2p/cases', {}, 'GET', true) || [];
        select.innerHTML = '<option value="">-- Нажми, чтобы выбрать кейс --</option>' + cachedP2PCases.map(item =>
            `<option value="${item.id}" data-price="${item.price_in_coins}" data-image="${item.image_url}" data-name="${escapeHTML(item.case_name)}">${escapeHTML(item.case_name)}</option>`
        ).join('');
    } catch { select.innerHTML = '<option value="">Ошибка загрузки</option>'; }
    loadP2PHistoryData();
};

window.closeP2PModal = () => document.getElementById('p2p-modal')?.classList.add('hidden');

window.calculateP2P = () => {
    const select = document.getElementById('p2p-case-select');
    const preview = document.getElementById('case-preview');
    if (!select?.value) {
        preview?.classList.remove('visible');
        setTimeout(() => { if (preview && !preview.classList.contains('visible')) preview.style.display = 'none'; }, 300);
        document.getElementById('p2p-price-per-item').innerText = 0;
        document.getElementById('p2p-total').innerText = 0;
        return;
    }
    const opt = select.options[select.selectedIndex];
    const price = parseInt(opt.dataset.price, 10) || 0;
    const q = parseInt(document.getElementById('p2p-quantity').value, 10) || 0;
    document.getElementById('p2p-price-per-item').innerText = price;
    document.getElementById('p2p-total').innerText = price * q;
    if (preview) { preview.style.display = 'flex'; requestAnimationFrame(() => preview.classList.add('visible')); }
    document.getElementById('preview-img').src = opt.dataset.image;
    document.getElementById('preview-name').innerText = opt.dataset.name;
    document.getElementById('preview-price-text').innerText = price;
};

window.createP2PTrade = async () => {
    const select = document.getElementById('p2p-case-select');
    const q = parseInt(document.getElementById('p2p-quantity').value, 10);
    if (!select.value || q <= 0) return customAlert('Выберите кейс и количество!');
    try {
        await makeApiRequest('/api/v1/p2p/create', { case_id: parseInt(select.value, 10), quantity: q }, 'POST');
        customAlert('✅ Заявка создана! Ждите подтверждения админа.');
        select.value = ''; document.getElementById('p2p-quantity').value = 1;
        window.calculateP2P(); loadP2PHistoryData(); checkActiveTradesBackground();
    } catch {}
};

window.openHistoryModal = () => { document.getElementById('history-modal-window')?.classList.add('active'); loadP2PHistoryData(); };
window.closeHistoryModal = () => document.getElementById('history-modal-window')?.classList.remove('active');

async function loadP2PHistoryData() {
    const list = document.getElementById('full-history-list');
    const btn = document.getElementById('smart-history-btn');
    const btnText = document.getElementById('smart-btn-text');
    const btnIcon = btn?.querySelector('.btn-icon');
    if (document.getElementById('history-modal-window')?.classList.contains('active') && list) {
        list.innerHTML = '<div style="text-align:center;padding:20px;color:#666;"><i class="fa-solid fa-circle-notch fa-spin"></i> Загрузка...</div>';
    }
    try {
        const trades = await makeApiRequest('/api/v1/p2p/my_trades', {}, 'POST', true) || [];
        const prio = { active: 1, review: 2, pending: 3, completed: 4, canceled: 5 };
        trades.sort((a, b) => (prio[a.status] || 9) - (prio[b.status] || 9));
        const active = trades.find(t => ['active', 'review', 'pending'].includes(t.status));

        if (btn && btnText && btnIcon) {
            btn.classList.toggle('active-trade', Boolean(active));
            if (active?.status === 'active') { btnText.innerText = '🔥 ТРЕБУЕТ ДЕЙСТВИЯ'; btnIcon.innerHTML = '<i class="fa-solid fa-fire"></i>'; }
            else if (active?.status === 'review') { btnText.innerText = '👀 ПРОВЕРКА АДМИНОМ'; btnIcon.innerHTML = '<i class="fa-solid fa-hourglass-half"></i>'; }
            else if (active) { btnText.innerText = '⏳ ОЖИДАНИЕ ЗАЯВКИ'; btnIcon.innerHTML = '<i class="fa-regular fa-clock"></i>'; }
            else { btnText.innerText = 'История сделок'; btnIcon.innerHTML = '<i class="fa-solid fa-clock-rotate-left"></i>'; }
        }

        if (!trades.length) { list.innerHTML = '<div style="text-align:center;margin-top:50px;color:#666;">История пуста</div>'; return; }
        const badges = {
            pending: '<span style="color:#aaa;background:rgba(255,255,255,0.1);padding:2px 8px;border-radius:4px;font-size:10px;">⏳ Ожидание</span>',
            active: '<span style="color:#000;background:#ffcc00;padding:2px 8px;border-radius:4px;font-size:10px;font-weight:bold;">🔥 Действуй</span>',
            review: '<span style="color:#fff;background:#2AABEE;padding:2px 8px;border-radius:4px;font-size:10px;">👀 Проверка</span>',
            completed: '<span style="color:#fff;background:#34c759;padding:2px 8px;border-radius:4px;font-size:10px;">✅ Готово</span>',
            canceled: '<span style="color:#fff;background:#ff3b30;padding:2px 8px;border-radius:4px;font-size:10px;">❌ Отмена</span>'
        };
        list.innerHTML = trades.map(t => {
            const caseName = t.case_name || cachedP2PCases.find(c => c.id == t.case_id)?.case_name || `Кейс #${t.case_id}`;
            const action = t.status === 'active'
                ? `<div style="margin-top:10px;background:rgba(255,204,0,0.1);padding:10px;border-radius:8px;border:1px dashed #ffcc00;"><div style="font-size:11px;color:#ccc;margin-bottom:8px;">1. Отправь трейд: <a href="${t.trade_url_given}" target="_blank" style="color:#2AABEE;font-weight:bold;">Открыть Steam</a></div><button onclick="confirmP2PSent(${t.id})" class="action-btn" style="width:100%;height:36px;background:#ffcc00;color:#000;border-radius:8px;">✅ Я передал скин</button></div>`
                : '';
            return `<div style="background:#2c2c2e;border-radius:14px;padding:12px;border:1px solid rgba(255,255,255,0.05);margin-bottom:10px;"><div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:5px;"><div><div style="font-weight:700;font-size:14px;color:#fff;">${escapeHTML(caseName)}</div><div style="font-size:11px;color:#8E8E93;">Кол-во: ${t.quantity} шт.</div></div><div style="text-align:right;"><div style="color:#ffcc00;font-weight:700;font-size:14px;">+${t.total_coins}</div><div style="font-size:10px;color:#666;">#${t.id}</div></div></div><div style="display:flex;justify-content:space-between;align-items:center;margin-top:5px;">${badges[t.status] || ''}<div style="font-size:10px;color:#666;">${new Date(t.created_at || Date.now()).toLocaleDateString()}</div></div>${action}</div>`;
        }).join('');
    } catch { if (list) list.innerHTML = '<div style="color:red;text-align:center;">Ошибка</div>'; }
}

window.confirmP2PSent = (tradeId) => {
    customConfirm('Вы точно передали предмет в Steam?', async (ok) => {
        if (!ok) return;
        try {
            await makeApiRequest('/api/v1/p2p/confirm_sent', { trade_id: parseInt(tradeId, 10) }, 'POST');
            customAlert('Отлично! Админ проверит поступление и начислит монеты.');
            loadP2PHistoryData(); checkActiveTradesBackground();
        } catch {}
    });
};

async function checkActiveTradesBackground(preloadedTrades = null) {
    try {
        const trades = preloadedTrades || await makeApiRequest('/api/v1/p2p/my_trades', {}, 'POST', true);
        if (!Array.isArray(trades)) return;
        const prio = { active: 1, review: 2, pending: 3 };
        const active = trades.filter(t => prio[t.status]).sort((a, b) => prio[a.status] - prio[b.status]);
        const btn = document.getElementById('open-p2p-modal-btn');
        if (!btn) return;
        if (active.length) {
            const t = active[0];
            btn.classList.add('has-active-trade');
            btn.querySelector('.p2p-title').innerText = t.status === 'active' ? 'ТРЕБУЕТСЯ ДЕЙСТВИЕ' : (t.status === 'review' ? 'ПРОВЕРКА АДМИНОМ' : 'ЗАЯВКА СОЗДАНА');
            btn.querySelector('.p2p-subtitle').innerText = t.status === 'active' ? 'Передайте скин в Steam' : (t.status === 'review' ? 'Ожидайте начисления монет' : 'Ожидание принятия...');
            btn.querySelector('.p2p-icon-box').innerHTML = t.status === 'active' ? '<i class="fa-solid fa-fire"></i>' : (t.status === 'review' ? '<i class="fa-solid fa-hourglass-half"></i>' : '<i class="fa-regular fa-clock"></i>');
        } else {
            btn.classList.remove('has-active-trade');
            btn.querySelector('.p2p-title').innerText = 'Trade-In';
            btn.querySelector('.p2p-subtitle').innerHTML = 'Обмен кейсов на <i class="fa-solid fa-coins" style="color:#ffd700;"></i>';
            btn.querySelector('.p2p-icon-box').innerHTML = '<i class="fa-solid fa-arrow-right-arrow-left"></i>';
        }
    } catch {}
}

// ================================================================
// 19. SWAP (TRADE-UP КОНТРАКТ, 3 ЭТАПА)
// ================================================================
let swapGivenItems = new Map();
let swapTargetItem = null;
let globalMarketItems = [];
let currentSwapStep = 1;

window.openSwapModal = async () => {
    const msgCount = userData.monthly_message_count || 0;
    const reqMsgs = 300;
    document.getElementById('swap-modal')?.classList.remove('hidden');

    const loader = document.getElementById('swap-loader');
    const footer = document.getElementById('swap-footer');

    if (msgCount < reqMsgs) {
        if (loader) loader.style.display = 'none';
        document.getElementById('swap-content-area')?.classList.add('hidden');
        if (footer) footer.style.display = 'none';
        const locked = document.getElementById('swap-locked-area');
        if (locked) {
            locked.classList.remove('hidden');
            const p = locked.querySelector('p');
            if (p) p.innerHTML = 'Обменник доступен только активным зрителям. Для разблокировки нужно написать <b>300 сообщений</b> за месяц на Twitch.';
        }
        const prog = document.getElementById('swap-msg-progress');
        if (prog) prog.textContent = msgCount;
        setTimeout(() => {
            const bar = document.getElementById('swap-msg-bar');
            if (bar) bar.style.width = Math.min((msgCount / reqMsgs) * 100, 100) + '%';
        }, 100);
        return;
    }

    document.getElementById('swap-locked-area')?.classList.add('hidden');
    if (footer) footer.style.display = 'block';
    document.getElementById('swap-content-area')?.classList.add('hidden');
    if (loader) { loader.style.display = 'flex'; loader.innerHTML = '<div class="rfl-spinner"></div><span>Загрузка инвентаря...</span>'; }

    swapGivenItems.clear(); swapTargetItem = null; currentSwapStep = 1; globalMarketItems = [];

    try {
        const invRes = await makeApiRequest('/api/v1/user/inventory', {}, 'POST', true).catch(() => []);
        const raw = Array.isArray(invRes) ? invRes : (invRes?.items || invRes?.data || []);
        const amnestyMs = new Date('2026-07-15T00:00:00+03:00').getTime();
        const nowMs = Date.now();

        const processed = raw
            .filter(i => i?.status && ['pending', 'available'].includes(i.status) && i.is_swapped !== true && i.image_url?.startsWith('http'))
            .map(item => {
                let isExpired = false;
                if (item.updated_at) {
                    const updMs = new Date(item.updated_at).getTime();
                    const lifeDays = (updMs >= amnestyMs && ['raffle', 'auction', 'twitch'].includes(item.source)) ? 3 : 14;
                    isExpired = nowMs >= updMs + lifeDays * 86400000;
                }
                let isLocked = false, lockReason = '';
                if (item.source === 'raffle') { isLocked = true; lockReason = 'С розыгрыша'; }
                else if (item.source === 'auction') { isLocked = true; lockReason = 'С аукциона'; }
                else if (isExpired) { isLocked = true; lockReason = 'Сгорел'; }
                return { ...item, isLocked, lockReason };
            })
            .sort((a, b) => Number(a.isLocked) - Number(b.isLocked));

        renderSwapInventory(processed);
        if (loader) loader.style.display = 'none';
        document.getElementById('swap-content-area')?.classList.remove('hidden');
        goToSwapStep(1);
    } catch (e) {
        console.error('ОШИБКА В СВАПЕ:', e);
        if (loader) { loader.innerHTML = '<span style="color:#ff3b30;">Ошибка интерфейса</span>'; loader.style.display = 'flex'; }
    }
};

window.closeSwapModal = () => document.getElementById('swap-modal')?.classList.add('hidden');

function goToSwapStep(step) {
    currentSwapStep = step;
    [1, 2, 3].forEach(s => document.getElementById(`swap-step-${s}`)?.classList.toggle('hidden', s !== step));
    const backBtn = document.getElementById('swap-back-btn');
    const mainBtn = document.getElementById('swap-main-btn');
    backBtn?.classList.toggle('hidden', step === 1);
    if (step === 1) updateSwapBtnStep1();
    else if (step === 2) { renderSwapMarket(); updateSwapBtnStep2(); }
    else { renderSwapConfirmation(); if (mainBtn) { mainBtn.disabled = false; mainBtn.innerText = 'ПОДТВЕРДИТЬ СВАП'; } }
}

window.swapGoBack = () => { if (currentSwapStep > 1) goToSwapStep(currentSwapStep - 1); };

window.handleSwapMainBtn = async () => {
    if (currentSwapStep === 1) {
        const btn = document.getElementById('swap-main-btn');
        const orig = btn.innerText;
        const total = Number(Array.from(swapGivenItems.values()).reduce((s, i) => s + i.price, 0).toFixed(2));
        if (total <= 0) return customAlert('Выберите хотя бы один предмет для обмена!');
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Подбор скинов...';
        btn.disabled = true;
        try {
            const raw = await makeApiRequest(`/api/v1/shop/market_cache?min_price=${(total * 0.4).toFixed(2)}&max_price=${(total * 0.8).toFixed(2)}`, {}, 'GET', true);
            globalMarketItems = Array.isArray(raw) ? raw : (raw?.items || raw?.data || []);
            goToSwapStep(2);
        } catch {
            customAlert('Не удалось загрузить варианты для замены.');
        } finally {
            btn.innerText = orig; btn.disabled = false;
        }
    } else if (currentSwapStep === 2) {
        goToSwapStep(3);
    } else {
        executeSwap();
    }
};

function renderSwapInventory(items) {
    const grid = document.getElementById('swap-inventory-grid');
    if (!items.length) {
        grid.innerHTML = '<div style="grid-column:1/-1;text-align:center;color:#a1a1aa;font-size:11px;margin-top:24px;line-height:1.4;"><i class="fa-solid fa-box-open" style="font-size:22px;color:#52525b;margin-bottom:8px;display:block;"></i>Нет доступных предметов</div>';
        return;
    }
    grid.innerHTML = items.map(item => {
        const price = Number(((parseFloat(item.replaced_price) > 0 ? parseFloat(item.replaced_price) : (parseFloat(item.price_rub) || 0))).toFixed(2));
        const shortName = (item.name || 'Скин').split('|').pop().trim();
        if (item.isLocked) {
            return `<div class="rfl-swap-card is-locked" onclick="customAlert('Этот предмет нельзя использовать в обмене! Причина: ${item.lockReason}')"><img src="${item.image_url}" decoding="async"><div class="rfl-swap-name" style="color:#71717a;">${escapeHTML(shortName)}</div><div class="rfl-swap-lock-pill"><i class="fa-solid fa-lock" style="font-size:7px;"></i><span>${escapeHTML(item.lockReason)}</span></div></div>`;
        }
        const sel = swapGivenItems.has(item.history_id);
        return `<div class="rfl-swap-card ${sel ? 'is-selected-give' : ''}" id="swap-inv-${item.history_id}" onclick="toggleGiveItem(${item.history_id},${price},'${item.name.replace(/'/g, "\\'")}','${item.image_url}')"><img src="${item.image_url}"  decoding="async"><div class="rfl-swap-name">${escapeHTML(shortName)}</div><div class="rfl-swap-price">${price} <i class="fa-solid fa-coins"></i></div><div class="swap-check rfl-swap-check ${sel ? '' : 'hidden'}"><i class="fa-solid fa-check"></i></div></div>`;
    }).join('');
}

window.toggleGiveItem = (historyId, price, name, imageUrl) => {
    const card = document.getElementById(`swap-inv-${historyId}`);
    if (!card) return;
    if (swapGivenItems.has(historyId)) {
        swapGivenItems.delete(historyId);
        card.classList.remove('is-selected-give');
        card.querySelector('.swap-check')?.classList.add('hidden');
    } else {
        if (swapGivenItems.size >= 4) return customAlert('Максимум 4 предмета!');
        swapGivenItems.set(historyId, { price, name, image_url: imageUrl });
        card.classList.add('is-selected-give');
        card.querySelector('.swap-check')?.classList.remove('hidden');
    }
    const total = Number(Array.from(swapGivenItems.values()).reduce((s, i) => s + i.price, 0).toFixed(2));
    if (swapTargetItem && swapTargetItem.price > total) swapTargetItem = null;
    document.getElementById('swap-give-sum').innerText = total;
    updateSwapBtnStep1();
    window.Telegram?.WebApp?.HapticFeedback?.selectionChanged?.();
};

function updateSwapBtnStep1() {
    const btn = document.getElementById('swap-main-btn');
    if (!btn) return;
    btn.disabled = swapGivenItems.size === 0;
    btn.innerText = btn.disabled ? 'ВЫБЕРИТЕ СВОИ ПРЕДМЕТЫ' : 'ВЫБРАТЬ СКИН НА ЗАМЕНУ';
}

function updateSwapBtnStep2() {
    const btn = document.getElementById('swap-main-btn');
    if (!btn) return;
    btn.disabled = !swapTargetItem;
    btn.innerText = btn.disabled ? 'ВЫБЕРИТЕ СКИН С МАРКЕТА' : 'ПЕРЕЙТИ К ОБМЕНУ';
}

window.renderSwapMarket = function() {
    const grid = document.getElementById('swap-market-grid');
    const q = (document.getElementById('swap-search-input')?.value || '').toLowerCase().trim();
    const total = Array.from(swapGivenItems.values()).reduce((s, i) => s + i.price, 0);
    const maxP = total * 0.8, minP = total * 0.4;
    const blacklist = ['sticker |', 'graffiti |', 'patch |', 'music kit |', 'pin |', 'charm |', 'pass |', 'case', 'кейс', 'capsule', 'капсула', 'terminal', 'терминал', 'token'];

    const avail = globalMarketItems.filter(item => {
        const p = parseFloat(item.price_rub) || 0;
        const low = (item.market_hash_name || '').toLowerCase();
        return total > 0 && p <= maxP && p >= minP && (!q || low.includes(q)) && !blacklist.some(j => low.includes(j));
    });

    if (!avail.length) {
        grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;color:#a1a1aa;font-size:11px;margin-top:24px;">${total <= 0 ? 'Сначала выберите свои скины для обмена.' : (q ? 'По вашему запросу ничего не найдено.' : `Нет скинов в диапазоне<br><b style="color:#fbbf24;">от ${minP.toFixed(0)} до ${maxP.toFixed(0)} монет</b>.`)}</div>`;
        return;
    }

    grid.innerHTML = avail.map(item => {
        const pRub = parseFloat(item.price_rub) || 0;
        const sel = swapTargetItem?.name === item.market_hash_name;
        const m = item.market_hash_name.match(/^(.*?)\s*\|\s*(.*?)(?:\s*\((.*?)\))?$/);
        const weapon = m ? m[1] : '', skin = m ? m[2] : item.market_hash_name.split('|').pop().trim(), cond = m?.[3] || '';
        return `<div class="rfl-swap-card is-market market-card-item ${sel ? 'is-selected-take' : ''}" data-id="${item.market_hash_name.replace(/"/g, '&quot;')}" onclick="selectTargetItem('${item.market_hash_name.replace(/'/g, "\\'")}',${pRub},'${item.image_url}')"><img src="${item.image_url}"  decoding="async">${weapon ? `<div class="rfl-swap-weapon">${escapeHTML(weapon)}</div>` : ''}<div class="rfl-swap-name">${escapeHTML(skin)}</div>${cond ? `<div class="rfl-swap-cond">${escapeHTML(cond)}</div>` : ''}<div class="rfl-swap-price">${pRub} <i class="fa-solid fa-coins"></i></div><div class="swap-check rfl-swap-check ${sel ? '' : 'hidden'}"><i class="fa-solid fa-check"></i></div></div>`;
    }).join('');
};

window.selectTargetItem = (name, price, imageUrl) => {
    swapTargetItem = swapTargetItem?.name === name ? null : { name, price, image_url: imageUrl };
    document.getElementById('swap-take-price').innerText = swapTargetItem ? Number(swapTargetItem.price.toFixed(2)) : 0;
    document.querySelectorAll('#swap-market-grid .market-card-item').forEach(c => {
        c.classList.remove('is-selected-take');
        c.querySelector('.swap-check')?.classList.add('hidden');
    });
    if (swapTargetItem) {
        const card = document.querySelector(`#swap-market-grid .market-card-item[data-id="${swapTargetItem.name.replace(/"/g, '\\"')}"]`);
        card?.classList.add('is-selected-take');
        card?.querySelector('.swap-check')?.classList.remove('hidden');
    }
    updateSwapBtnStep2();
    window.Telegram?.WebApp?.HapticFeedback?.selectionChanged?.();
};

function renderSwapConfirmation() {
    document.getElementById('swap-confirm-sum').innerText = Number(Array.from(swapGivenItems.values()).reduce((s, i) => s + i.price, 0).toFixed(2));
    document.getElementById('swap-confirm-give-grid').innerHTML = Array.from(swapGivenItems.values()).map(i =>
        `<div style="background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.07);border-radius:7px;padding:3px;display:flex;align-items:center;justify-content:center;"><img src="${i.image_url}" style="width:30px;height:30px;object-fit:contain;"></div>`
    ).join('');
    if (swapTargetItem) {
        document.getElementById('swap-confirm-take-img').src = swapTargetItem.image_url;
        document.getElementById('swap-confirm-take-name').innerText = swapTargetItem.name.split('|').pop();
        document.getElementById('swap-confirm-take-price').innerText = Number(swapTargetItem.price.toFixed(2));
    }
}

window.executeSwap = async () => {
    if (!swapGivenItems.size || !swapTargetItem) return;
    const btn = document.getElementById('swap-main-btn');
    btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Выполняем...';
    try {
        const res = await makeApiRequest('/api/v1/swap/execute', {
            history_ids: Array.from(swapGivenItems.keys()),
            target_market_name: swapTargetItem.name
        }, 'POST');
        closeSwapModal();

        const modal = document.getElementById('r-modal');
        const winScreen = document.getElementById('r-win');
        if (modal && winScreen && res?.item) {
            ['r-top-header', 'r-bottom-progress', 'r-area'].forEach(id => { const el = document.getElementById(id); if (el) el.style.display = 'none'; });
            const isNoCond = /sticker|наклейка|graffiti|граффити|patch|нашивка|charm|брелок|pin|значок/i.test(res.item.name);
            const m = res.item.name.match(/^(.*?)\s*\|\s*(.*?)(?:\s*\((.*?)\))?$/);
            const skinName = m ? `${m[1]} | ${m[2]}` : res.item.name.split('|').pop().trim();
            const condHtml = isNoCond ? '' : `<div style="font-size:11px;color:#8e8e93;margin-bottom:2px;text-align:center;">${escapeHTML(formatCaseSkinWearRu(m?.[3] || 'Factory New', res.item.name))}</div>`;

            winScreen.innerHTML = `<h2 style="color:#ffcc00;margin-bottom:10px;text-transform:uppercase;text-shadow:0 0 20px rgba(255,215,0,0.5);">ОБМЕН УСПЕШЕН!</h2><img src="${res.item.image_url}" class="win-img" style="width:150px;height:150px;object-fit:contain;"><h3 style="color:#fff;margin-top:15px;margin-bottom:2px;font-weight:700;text-align:center;padding:0 10px;">${escapeHTML(skinName)}</h3>${condHtml}<div style="font-size:12px;color:#cbd5e0;font-weight:500;margin-bottom:20px;text-align:center;">${res.item.price} <i class="fa-solid fa-coins" style="color:#ffd700;font-size:10px;"></i></div><button class="action-btn btn-buy" style="width:220px;height:48px;font-size:14px;margin-bottom:10px;background:#34c759;color:#000;border:none;font-weight:800;border-radius:8px;" onclick="closeRoulette();claimItem(${res.item.id})">ЗАБРАТЬ В STEAM</button><button class="action-btn" style="background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);color:#ccc;width:220px;height:44px;margin-bottom:15px;border-radius:8px;" onclick="closeRoulette();sellForTickets(${res.item.id},${res.item.price})">ПРОДАТЬ ЗА ${res.item.price} 🎟️</button><button class="action-btn btn-secondary-action" style="width:220px;background:transparent;border:none;color:#888;" onclick="closeRoulette();">Закрыть</button>`;
            winScreen.style.display = 'flex';
            modal.style.display = 'flex';
        } else {
            customAlert(`✅ Успешно! Вы получили:\n${swapTargetItem.name}`);
        }
        if (typeof checkBalance === 'function') checkBalance(true);
        if (typeof loadData === 'function') loadData(true);
    } catch (e) { console.error('Ошибка свапа:', e); }
    finally { btn.disabled = false; btn.innerText = 'ПОДТВЕРДИТЬ СВАП'; }
};

// ================================================================
// 20. ТРАСТ-ФАКТОР И АМНИСТИЯ
// ================================================================
window.showTrustTooltip = function(title, htmlContent) {
    const overlay = document.createElement('div');
    overlay.className = 'trust-tooltip-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.8);z-index:2147483647;display:flex;align-items:center;justify-content:center;backdrop-filter:blur(5px);opacity:0;transition:opacity 0.2s;';
    overlay.innerHTML = `<div class="custom-confirm-box" style="padding:20px;width:85%;max-width:340px;background:#1c1c1e;border-radius:16px;border:1px solid rgba(255,215,0,0.3);text-align:center;box-shadow:0 10px 40px rgba(0,0,0,0.8);"><div style="font-size:12px;color:#ddd;line-height:1.4;text-align:left;margin-bottom:20px;">${htmlContent}</div><button onclick="const o=this.closest('.trust-tooltip-overlay');o.style.opacity='0';setTimeout(()=>o.remove(),200);" style="width:100%;padding:12px;font-size:13px;background:#ffcc00;color:#000;border:none;border-radius:10px;font-weight:700;cursor:pointer;text-transform:uppercase;">ПОНЯТНО</button></div>`;
    document.body.appendChild(overlay);
    requestAnimationFrame(() => { overlay.style.opacity = '1'; });
};

window.showAmnestyLockAlert = function(msgsLeft) {
    const done = Math.max(0, 100 - msgsLeft);
    const overlay = document.createElement('div');
    overlay.className = 'amnesty-special-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.8);z-index:2147483647;display:flex;align-items:center;justify-content:center;backdrop-filter:blur(5px);opacity:0;transition:opacity 0.2s;';
    overlay.innerHTML = `<div style="padding:24px 20px;width:85%;max-width:340px;background:#1c1c1e;border-radius:16px;border:1px solid rgba(255,149,0,0.4);text-align:center;box-shadow:0 10px 40px rgba(0,0,0,0.8);display:flex;flex-direction:column;gap:16px;"><div style="font-size:44px;color:#ff9500;"><i class="fa-solid fa-lock"></i></div><div style="font-size:18px;font-weight:900;color:#fff;text-transform:uppercase;">Нужен актив</div><div style="font-size:12px;color:#ccc;line-height:1.4;">Для амнистии необходимо написать <b style="color:#fff;">100 сообщений</b> на Твиче за активную сессию.</div><div style="width:100%;background:rgba(255,255,255,0.03);border-radius:10px;padding:12px;box-sizing:border-box;"><div style="display:flex;justify-content:space-between;font-size:11px;font-weight:800;margin-bottom:8px;font-family:'SF Mono',monospace;"><span style="color:#aaa;">${done}</span><span style="color:#ff9500;font-size:10px;">Осталось: ${msgsLeft}</span><span style="color:#aaa;">100</span></div><div style="width:100%;height:8px;border-radius:4px;background:rgba(0,0,0,0.6);overflow:hidden;"><div style="height:100%;width:${Math.min(100, done)}%;background:linear-gradient(90deg,#ff3b30,#ff9500);"></div></div></div><div style="font-size:10px;color:#666;">Данные сбрасываются каждый день, пишите за один стрим.</div><div style="display:flex;flex-direction:column;gap:8px;"><button onclick="window.open('https://www.twitch.tv/hatelove_ttv','_blank')" style="width:100%;padding:14px;font-size:13px;background:#9146ff;color:#fff;border:none;border-radius:12px;font-weight:800;cursor:pointer;text-transform:uppercase;"><i class="fa-brands fa-twitch"></i> Перейти на Twitch</button><button onclick="const o=this.closest('.amnesty-special-overlay');o.style.opacity='0';setTimeout(()=>{o.remove();openTrustModal();},200);" style="width:100%;padding:14px;font-size:13px;background:rgba(255,255,255,0.05);color:#aaa;border:none;border-radius:12px;font-weight:700;cursor:pointer;text-transform:uppercase;">Назад</button></div></div>`;
    document.body.appendChild(overlay);
    requestAnimationFrame(() => { overlay.style.opacity = '1'; });
};

window.showAmnestyRedPillAlert = function() {
    const overlay = document.createElement('div');
    overlay.className = 'amnesty-special-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.8);z-index:2147483647;display:flex;align-items:center;justify-content:center;backdrop-filter:blur(5px);opacity:0;transition:opacity 0.2s;';
    overlay.innerHTML = `<div style="padding:24px 20px;width:85%;max-width:340px;background:#1c1c1e;border-radius:16px;border:1px solid rgba(255,59,48,0.3);text-align:center;box-shadow:0 10px 40px rgba(0,0,0,0.8);display:flex;flex-direction:column;gap:16px;"><div style="font-size:44px;color:#ff3b30;"><i class="fa-solid fa-capsules"></i></div><div style="font-size:18px;font-weight:900;color:#fff;text-transform:uppercase;">Путь ленивца</div><div style="font-size:13px;color:#ccc;line-height:1.5;">Ты выбрал <b style="color:#ff3b30;">Красную таблетку</b>.<br><br>Функция амнистии для твоего аккаунта <b style="color:#fff;">недоступна навсегда</b>.</div><button onclick="const o=this.closest('.amnesty-special-overlay');o.style.opacity='0';setTimeout(()=>{o.remove();openTrustModal();},200);" style="width:100%;padding:14px;font-size:13px;background:rgba(255,59,48,0.1);border:1px solid rgba(255,59,48,0.4);color:#ff3b30;border-radius:12px;font-weight:800;cursor:pointer;text-transform:uppercase;">ПОНЯТНО</button></div>`;
    document.body.appendChild(overlay);
    requestAnimationFrame(() => { overlay.style.opacity = '1'; });
};

window.handleAmnestyClick = function(dailyMsgs, needed, tookRedPill) {
    const overlay = document.querySelector('.custom-confirm-overlay');
    if (overlay) {
        overlay.classList.remove('visible');
        if (!overlay.id) overlay.remove();
    }
    setTimeout(() => {
        if (tookRedPill) showAmnestyRedPillAlert();
        else if (dailyMsgs < needed) showAmnestyLockAlert(needed - dailyMsgs);
        else claimTrustAmnesty();
    }, 80);
};

window.openTrustModal = () => {
    const score = userData.trust_score !== undefined ? parseFloat(userData.trust_score) : 30.0;
    const pct = Math.max(0, Math.min(100, score));
    const [levelText, levelColor, multText] = score < 30
        ? ['Пониженный', '#ff3b30', 'Цены x3']
        : (score >= 70 ? ['Повышенный', '#34c759', 'Цены x1'] : ['Базовый', '#a1a1aa', 'Цены x2']);

    const twMsgs = userData.monthly_message_count || 0;
    const twMins = userData.monthly_uptime_minutes || 0;
    const tgMsgs = userData.telegram_monthly_message_count || 0;
    const streak = userData.streak_days || 0;
    const dailyTwitch = userData.daily_message_count || 0;
    const tookRedPill = AppCache.getBootstrap()?.matrix_quest?.selected_pill === 'red';

    const statCard = (ico, col, title, val, norm, formula, pts, maxTxt) =>
        `<div style="background:rgba(18,18,24,0.82);border-radius:11px;border:1px solid rgba(255,255,255,0.08);padding:10px;"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;"><div style="font-size:12px;font-weight:800;color:#fff;display:flex;align-items:center;"><i class="${ico}" style="color:${col};width:16px;text-align:center;margin-right:6px;"></i> ${title}</div><div style="font-size:12px;font-weight:800;font-family:'SF Mono',monospace;color:#fff;">${val} <span style="color:#71717a;font-size:9px;">${norm}</span></div></div><div style="font-size:10px;color:#a1a1aa;line-height:1.35;"><span style="color:#888;">${formula}</span><div style="margin-top:6px;padding-top:6px;border-top:1px solid rgba(255,255,255,0.06);display:flex;justify-content:space-between;"><span style="color:#fbbf24;font-weight:700;">Заработано: ${pts}</span><span style="color:#71717a;font-weight:600;">${maxTxt}</span></div></div></div>`;

    window.trustTooltipContent = `<div style="width:100%;text-align:left;white-space:normal;display:flex;flex-direction:column;gap:8px;max-height:65vh;overflow-y:auto;padding-right:4px;">
        <div style="font-size:14px;font-weight:900;color:#fff;text-transform:uppercase;text-align:center;margin-bottom:4px;">Правила</div>
        <div style="font-size:11px;color:#d4d4d8;background:rgba(18,18,24,0.82);border:1px solid rgba(255,255,255,0.08);border-radius:11px;padding:10px;line-height:1.45;">Система поощряет активных зрителей. Ваш уровень Траста напрямую влияет на цены в магазине.<br><br><b style="color:#fff;">Как заработать баллы:</b><br>• Twitch (сообщения + просмотр) — макс. 80 баллов.<br>• Telegram (общение в чате) — макс. 80 баллов.<br>• Ежедневный Гринд (стрик) — +0.5 балла/день.<br><br><span style="color:#ff453a;font-weight:600;">* Для «Пониженного» статуса нормы активности снижены в 2 раза.</span><br><br><b style="color:#fff;">Амнистия:</b><br>Если Траст ниже 35, его можно восстановить до 35 баллов (1 раз в месяц).<br><span style="color:#fbbf24;font-weight:600;">Условие:</span> 100 сообщений на Твиче за активную сессию.<br><span style="color:#ff453a;font-weight:600;">Внимание:</span> выбравшие Красную Таблетку не могут запрашивать амнистию.</div>
        <div style="font-size:14px;font-weight:900;color:#fff;text-transform:uppercase;text-align:center;margin:6px 0 2px;">Статистика</div>
        ${statCard('fa-brands fa-twitch', '#9146ff', 'Сообщения (Twitch)', twMsgs, '/ 1500', 'Формула: (Сообщения / 1500) * 40.', Math.min((twMsgs / 1500) * 40, 40).toFixed(1), 'Макс: 40')}
        ${statCard('fa-solid fa-clock', '#9146ff', 'Просмотр (Twitch)', twMins + 'м', '/ 2400м', 'Формула: (Минуты / 2400) * 40.', Math.min((twMins / 2400) * 40, 40).toFixed(1), 'Макс: 40')}
        ${statCard('fa-brands fa-telegram', '#2AABEE', 'Сообщения (TG)', tgMsgs, '/ 3500', 'Формула: (Сообщения / 3500) * 80.', Math.min((tgMsgs / 3500) * 80, 80).toFixed(1), 'Макс: 80')}
        ${statCard('fa-solid fa-fire', '#ff9500', 'Гринд (Стрик)', streak, 'дней', 'За ежедневное посещение бота без пропусков.', (streak * 0.5).toFixed(1), 'Без лимита')}
    </div>`;

    const amnestyBtn = score < 35
        ? `<div onclick="handleAmnestyClick(${dailyTwitch},100,${tookRedPill})" id="amnesty-trust-btn" style="flex:1;background:linear-gradient(135deg,rgba(255,59,48,0.18) 0%,rgba(255,149,0,0.14) 100%);border:1px solid rgba(255,149,0,0.45);border-radius:11px;padding:11px 6px;cursor:pointer;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;"><i class="fa-solid fa-handshake-angle" style="color:#fbbf24;font-size:17px;"></i><div style="font-size:10px;font-weight:800;color:#fff;text-transform:uppercase;">Амнистия</div></div>`
        : '';

    showShopModal({
        title: `<div style="display:flex;flex-direction:column;align-items:center;gap:4px;"><i class="fa-solid fa-shield-halved" style="font-size:20px;color:${levelColor};filter:drop-shadow(0 0 10px ${levelColor}70);"></i><span>ТРАСТ-ФАКТОР</span></div>`,
        subtitle: `<div style="white-space:normal;text-align:center;color:#d4d4d8;display:flex;flex-direction:column;align-items:center;gap:10px;width:100%;box-sizing:border-box;">
            <div style="font-size:10.5px;color:#a1a1aa;line-height:1.35;">Уровень доверия напрямую влияет на цены в магазине и доступность гаранта.</div>
            <div class="rfl-stats-card" style="width:100%;padding:14px 12px 12px;display:flex;flex-direction:column;align-items:center;gap:10px;">
                <div style="display:flex;justify-content:center;align-items:center;gap:6px;font-size:10px;line-height:1;">
                    <span style="color:${levelColor};font-weight:800;text-transform:uppercase;background:${levelColor}18;padding:3px 8px;border-radius:6px;border:1px solid ${levelColor}45;">${levelText}</span>
                    <span style="color:#52525b;">•</span>
                    <span style="color:#e4e4e7;font-weight:700;">${multText}</span>
                </div>
                <div style="display:flex;align-items:baseline;justify-content:center;gap:4px;line-height:1;">
                    <span style="font-size:34px;font-weight:900;color:${levelColor};font-family:'SF Mono',Consolas,monospace;text-shadow:0 0 14px ${levelColor}45;letter-spacing:-1px;">${score.toFixed(1)}</span>
                    <span style="font-size:11px;color:#71717a;font-weight:700;">/ 100</span>
                </div>
                <div style="width:100%;padding:0 4px;box-sizing:border-box;">
                    <div style="position:relative;width:100%;height:14px;margin-bottom:2px;">
                        <div style="position:absolute;top:0;left:${pct}%;transform:translateX(-50%);color:#fff;font-size:14px;line-height:1;transition:left 0.4s ease;"><i class="fa-solid fa-caret-down"></i></div>
                    </div>
                    <div style="width:100%;height:6px;border-radius:999px;background:linear-gradient(to right,#ff3b30 0%,#3a3a3c 30%,#3a3a3c 70%,#34c759 100%);box-shadow:0 0 10px ${levelColor}40;"></div>
                    <div style="position:relative;width:100%;height:12px;margin-top:6px;">
                        <span style="position:absolute;top:0;left:0%;color:#71717a;font-size:9.5px;font-weight:800;line-height:1;">0</span>
                        <span style="position:absolute;top:0;left:30%;transform:translateX(-50%);color:#a1a1aa;font-size:9.5px;font-weight:800;line-height:1;">30</span>
                        <span style="position:absolute;top:0;left:70%;transform:translateX(-50%);color:#4ade80;font-size:9.5px;font-weight:800;line-height:1;">70</span>
                        <span style="position:absolute;top:0;right:0%;color:#71717a;font-size:9.5px;font-weight:800;line-height:1;">100</span>
                    </div>
                </div>
            </div>
            <div style="display:flex;gap:8px;width:100%;">
                <div onclick="showTrustTooltip('Статистика и Правила',window.trustTooltipContent)" style="flex:1;background:rgba(18,18,24,0.82);border-radius:11px;border:1px solid rgba(255,255,255,0.1);padding:11px 6px;cursor:pointer;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;">
                    <i class="fa-solid fa-circle-question" style="color:#d8b4fe;font-size:17px;"></i>
                    <div style="font-size:10px;font-weight:800;color:#fff;text-transform:uppercase;">Правила и статистика</div>
                </div>
                ${amnestyBtn}
            </div>
        </div>`,
        confirmText: 'ЗАКРЫТЬ',
        confirmClass: 'btn-cancel-modal',
        showCancel: false,
        onConfirm: (close) => close()
    });
};
window.claimTrustAmnesty = async function() {
    customConfirm('Использовать Амнистию?\n\nТвои штрафы сгорят, а траст станет равен 35 (Базовый).\n\nЭту кнопку можно использовать только 1 раз в месяц!', async (ok) => {
        if (!ok) { setTimeout(openTrustModal, 100); return; }
        const btn = document.getElementById('amnesty-trust-btn');
        if (btn) { btn.style.pointerEvents = 'none'; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin" style="color:#ff9500;font-size:20px;"></i><div style="font-size:10px;font-weight:800;color:#fff;text-transform:uppercase;">Сбрасываем</div>'; }
        try {
            await makeApiRequest('/api/v1/user/trust/amnesty', {}, 'POST');
            window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('success');
            userData.trust_score = 35.0; userData.penalty_points = 0;
            refreshDataSilently(true);
            customAlert('✅ Амнистия применена! Твой траст-фактор восстановлен до 35.', () => setTimeout(openTrustModal, 100));
        } catch (e) {
            if (btn) { btn.style.pointerEvents = 'auto'; btn.innerHTML = '<i class="fa-solid fa-handshake-angle" style="color:#ff9500;font-size:20px;"></i><div style="font-size:10px;font-weight:800;color:#fff;text-transform:uppercase;">Амнистия</div>'; }
            customAlert('❌ ' + (e.message || 'Ошибка применения амнистии'), () => setTimeout(openTrustModal, 100));
        }
    });
};

// ================================================================
// 21. РАСПИСАНИЕ, ПОДПИСКА, FAQ, АДМИНКА И СУПЕРПРИЗ
// ================================================================
const dayNames = { monday: 'Понедельник', tuesday: 'Вторник', wednesday: 'Среда', thursday: 'Четверг', friday: 'Пятница', saturday: 'Суббота', sunday: 'Воскресенье' };
let currentSchedule = {};
let isScheduleEditMode = false;

window.openScheduleModal = async () => {
    document.getElementById('modal-schedule')?.classList.add('modal-active');
    const container = document.getElementById('schedule-container');
    const btnEdit = document.getElementById('btn-edit-schedule');
    const btnSave = document.getElementById('btn-save-schedule');
    isScheduleEditMode = false;
    if (btnEdit) { btnEdit.style.display = 'none'; btnEdit.style.color = 'var(--text-sec)'; }
    if (btnSave) btnSave.style.display = 'none';
    if (container) container.innerHTML = '<div style="text-align:center;color:#888;"><i class="fa-solid fa-circle-notch fa-spin"></i> Загрузка...</div>';
    window.Telegram?.WebApp?.HapticFeedback?.impactOccurred?.('light');
    try {
        const res = await makeApiRequest('/api/v1/schedule/get', {}, 'POST', true);
        if (res) {
            currentSchedule = res.schedule;
            if (res.is_admin && btnEdit) btnEdit.style.display = 'block';
            window.renderSchedule();
        } else if (container) {
            container.innerHTML = '<div style="text-align:center;color:var(--danger);">Ошибка загрузки расписания</div>';
        }
    } catch {
        if (container) container.innerHTML = '<div style="text-align:center;color:var(--danger);">Ошибка сети</div>';
    }
};

window.closeScheduleModal = () => document.getElementById('modal-schedule')?.classList.remove('modal-active');

window.renderSchedule = () => {
    const container = document.getElementById('schedule-container');
    if (!container) return;
    container.innerHTML = '';
    const todayKey = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'][new Date().getDay()];
    Object.entries(dayNames).forEach(([key, label]) => {
        const timeText = currentSchedule[key] || 'Выходной';
        const isToday = key === todayKey;
        const hl = isToday ? 'color:#FFD700;font-weight:900;text-shadow:0 0 10px rgba(255,215,0,0.3);' : '';
        const row = document.createElement('div');
        row.className = 'schedule-row';
        if (isToday) row.style.background = 'rgba(255,215,0,0.05)';
        row.innerHTML = `<div class="schedule-day" style="${hl}">${label}</div><div class="schedule-time" id="text-${key}" style="${hl}">${escapeHTML(timeText)}</div><input type="text" class="schedule-input" id="input-${key}" value="${escapeHTML(timeText)}">`;
        container.appendChild(row);
    });
};

window.toggleScheduleEdit = () => {
    isScheduleEditMode = !isScheduleEditMode;
    const btnEdit = document.getElementById('btn-edit-schedule');
    const btnSave = document.getElementById('btn-save-schedule');
    window.Telegram?.WebApp?.HapticFeedback?.impactOccurred?.('medium');
    Object.keys(dayNames).forEach(key => {
        const textEl = document.getElementById(`text-${key}`);
        const inpEl = document.getElementById(`input-${key}`);
        if (!textEl || !inpEl) return;
        if (!isScheduleEditMode) inpEl.value = currentSchedule[key];
        textEl.style.display = isScheduleEditMode ? 'none' : 'block';
        inpEl.style.display = isScheduleEditMode ? 'block' : 'none';
    });
    if (btnEdit) btnEdit.style.color = isScheduleEditMode ? 'var(--action)' : 'var(--text-sec)';
    if (btnSave) btnSave.style.display = isScheduleEditMode ? 'block' : 'none';
};

window.saveSchedule = async () => {
    const btnSave = document.getElementById('btn-save-schedule');
    const orig = btnSave.innerHTML;
    btnSave.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i> СОХРАНЕНИЕ...';
    btnSave.disabled = true;
    const next = {};
    Object.keys(dayNames).forEach(k => { next[k] = document.getElementById(`input-${k}`).value.trim() || 'Выходной'; });
    try {
        const res = await makeApiRequest('/api/v1/admin/schedule/update', { schedule: next }, 'POST');
        if (res?.success) {
            window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('success');
            customAlert('✅ Расписание успешно обновлено!');
            currentSchedule = next;
            window.toggleScheduleEdit();
            window.renderSchedule();
        }
    } catch {} finally { btnSave.innerHTML = orig; btnSave.disabled = false; }
};

window.openSubscriptionModal = () => {
    showShopModal({
        title: '<span style="color:#FFD700;font-weight:900;text-shadow:0 0 10px rgba(255,215,0,0.4);"><i class="fa-solid fa-crown"></i> HATElavka Premium</span>',
        subtitle: `<div style="text-align:left;font-size:12px;color:#ccc;line-height:1.4;"><div style="text-align:center;margin-bottom:15px;font-size:13px;color:#fff;font-weight:bold;">Модуль находится в разработке 🛠</div>Будущие преимущества подписки:<br><br><i class="fa-solid fa-shield-halved" style="color:#34c759;width:20px;"></i> Всегда <b style="color:#34c759;">зеленый</b> траст-фактор<br><i class="fa-solid fa-box-open" style="color:#2AABEE;width:20px;"></i> Бесплатный кейс раз в неделю<br><i class="fa-solid fa-fire" style="color:#ff9500;width:20px;"></i> Выделенный статус в Гринде<br><i class="fa-solid fa-ticket" style="color:#9146ff;width:20px;"></i> Закрытые Premium-розыгрыши</div>`,
        confirmText: 'КУПИТЬ (СКОРО)', confirmClass: 'btn-buy', showCancel: true,
        onConfirm: (close) => close()
    });
};

window.showFaq = () => {
    showShopModal({
        title: '📖 Как работает бот?',
        subtitle: `<div style="text-align:left;font-size:13px;line-height:1.35;color:#ddd;max-height:60vh;overflow-y:auto;padding-right:5px;"><div>Добро пожаловать в <b>HATElavka</b>! Чтобы ты не запутался, вот краткий путеводитель:</div><br><div><b style="color:#fff;">💰 Валюта и прогресс</b><br><span style="color:#ffd700;">•</span> <b>Монетки:</b> Твоя основная валюта, с помощью них ты можешь открывать кейсы и участвовать в платных ивентах.<br><span style="color:#2AABEE;">•</span> <b>Билеты:</b> Это монета активности, открывает возможность пользоваться аукционом и розыгрышами.</div><br><div><b style="color:#fff;">📋 Как зарабатывать</b><br>• <b>Задания и Челленджи:</b> Проявляй активность в TG/Twitch.<br>• <b>Недельные испытания:</b> Выполняй цели за неделю и получай приз недели.</div><br><div><b style="color:#fff;">🎁 Активности и Ивенты</b><br>Участвуй в различных <b>Ивентах</b>, делай ставки на <b>Аукционах</b> и крути <b>Рулетки</b> за скины.</div><br><div><b style="color:#fff;">🛒 TRADE IT</b><br>Продавай кейсы в разделе кейсы.<br>⚠️ <span style="color:#ff3b30;font-weight:700;">Обязательно укажи актуальную Trade Link Steam в профиле для вывода скинов!</span></div><div style="background:rgba(255,215,0,0.1);border-left:3px solid #ffd700;padding:6px 10px;border-radius:4px;margin:8px 0;">⚠️ <b style="color:#ffd700;">Помним, что Валя — соло-разработчик, баги это нормально! 😉</b></div><div><b style="color:#fff;">🔗 Важно:</b> Для работы авто-заданий привяжи аккаунт Telegram к Twitch. Если что-то не считается — пиши Валентину!</div></div>`,
        confirmText: 'Спасибо!', confirmClass: 'btn-yellow-modal', showCancel: false,
        onConfirm: (close) => close()
    });
};

window.toggleAdminMenu = () => {
    const btn = document.querySelector('.admin-fab-btn.toggle');
    if (!btn) return;
    btn.classList.toggle('active');
    document.getElementById('admin-menu-items')?.classList.toggle('show');
    const i = btn.querySelector('i');
    if (i) i.className = btn.classList.contains('active') ? 'fa-solid fa-xmark' : 'fa-solid fa-chevron-up';
};
window.openPassModal = () => {
    document.getElementById('password-modal')?.classList.remove('hidden');
    const inp = document.getElementById('admin-pass-input');
    if (inp) inp.value = '';
};
window.closePassModal = () => document.getElementById('password-modal')?.classList.add('hidden');
window.submitResetCache = () => {
    const pw = document.getElementById('admin-pass-input')?.value;
    if (!pw) return;
    closePassModal(); toggleAdminMenu();
    makeApiRequest('/api/v1/admin/shop/reset_cache', { password: pw }, 'POST')
        .then(() => { AppCache.clearData(); customAlert('✅ Кэш очищен'); })
        .catch(() => {});
};

document.body.addEventListener('click', async (event) => {
    const btn = event.target.closest('#claim-super-prize-btn');
    if (!btn || btn.disabled) return;
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';
    try {
        const res = await makeApiRequest('/api/v1/user/weekly_goals/claim_super_prize', {});
        if (res?.new_ticket_balance) {
            const tel = document.getElementById('ticketStats');
            if (tel) tel.textContent = res.new_ticket_balance;
        }
        btn.textContent = 'Получено!';
        btn.classList.add('action-btn', 'btn-disabled');
        if (window.Telegram?.WebApp) customAlert('Суперприз получен!');
    } catch {
        btn.disabled = false;
        btn.textContent = 'Забрать';
    }
});

// ================================================================
// 22. ЗАПУСК ПРИЛОЖЕНИЯ
// ================================================================
try {
    const bootEnv = detectEnvironmentSync();

    if (bootEnv.isTelegramApp && window.Telegram?.WebApp) {
        const tg = Telegram.WebApp;
        try { tg.ready(); } catch {}
        try { tg.expand(); } catch {}
        if (typeof tg.disableVerticalSwipes === 'function') { try { tg.disableVerticalSwipes(); } catch {} }

        document.body.classList.remove('browser-mode');
        document.body.classList.add('tg-mode');
        if (bootEnv.osPlatform === 'ios') document.body.classList.add('ios-mode');
        else if (bootEnv.osPlatform === 'android' || bootEnv.osPlatform === 'android_x') document.body.classList.add('android-mode');
        else document.body.classList.add('desktop-mode');

        if (bootEnv.deviceType === 'mobile' && tg.isVersionAtLeast?.('6.1') && typeof tg.requestFullscreen === 'function') {
            try { tg.requestFullscreen(); } catch {}
        }
    } else if (bootEnv.isVkApp) {
        document.body.classList.add('vk-mode');
        if (typeof vkBridge !== 'undefined') { try { vkBridge.send('VKWebAppInit'); } catch {} }
    } else {
        document.body.classList.add('browser-mode');
    }

    setupNewUI();
    initPullToRefresh();
    initBottomSwipe();
    initSwipeTabs();
    initSwipeHint();
    initShopScrollHint(); // <-- ДОБАВИТЬ
    main();

    clearInterval(heartbeatInterval);
    heartbeatInterval = setInterval(() => { if (!document.hidden) refreshDataSilently(); }, 60000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshDataSilently(); });
} catch (e) {
    console.error('Global init error', e);
    if (e.message === 'Security Block' || e.message === 'USER_BANNED') {
        dom.loaderOverlay?.classList.add('hidden');
    } else {
        customAlert('Критическая ошибка при запуске. Попробуйте перезагрузить приложение.');
    }
}
