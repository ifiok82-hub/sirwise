import { useState, useEffect, useRef } from 'react';
import { 
  GraduationCap, 
  Globe, 
  Award, 
  Lock, 
  Unlock, 
  BookOpen, 
  Download, 
  Smartphone, 
  Sparkles, 
  ShieldCheck, 
  CheckCircle, 
  Clock, 
  AlertTriangle, 
  X, 
  User, 
  Send,
  Check,
  RefreshCw,
  FileText,
  Shield,
  LogOut,
  AlertCircle,
  MessageSquare,
  FileSpreadsheet,
  Users,
  CreditCard,
  ExternalLink,
  ChevronRight,
  ArrowLeft
} from 'lucide-react';
import { usePWAInstall } from './usePWAInstall';
import { SirwiseLogo } from './components/SirwiseLogo';
import countriesData from '../data/countries.json';
import { OFFICIAL_PRODUCTS, DigitalProduct } from './data/products';

// User Profile Interface
interface UserProfile {
  email: string;
  name: string;
  phone: string;
  country: string;
  isLoggedIn: boolean;
  role: 'buyer' | 'admin';
}

// Audit Trail Logs from Backend
interface AuditLog {
  id: string;
  action: string;
  timestamp: string;
  user: string;
  severity: 'info' | 'warning' | 'critical';
}

// Verified User logs inside database
interface VerifiedUserRecord {
  id: string;
  name: string;
  email: string;
  phone: string;
  country: string;
  status: 'Verified' | 'Revoked' | 'Pending';
  timestamp: string;
  device: string;
}

function resolvePiSandboxMode(): boolean {
  const viteEnv = typeof import.meta !== 'undefined' ? (import.meta as any).env : undefined;
  const raw = String(
    viteEnv?.VITE_PI_SANDBOX ??
      process.env.NEXT_PUBLIC_PI_SANDBOX ??
      process.env.VITE_PI_SANDBOX ??
      'true'
  )
    .trim()
    .toLowerCase();
  return !(raw === 'false' || raw === '0' || raw === 'no');
}

function resolveApiBase(): string {
  const viteEnv = typeof import.meta !== 'undefined' ? (import.meta as any).env : undefined;
  const rawOverride = String(
    viteEnv?.VITE_API_BASE_URL ??
      process.env.NEXT_PUBLIC_API_BASE_URL ??
      process.env.VITE_API_BASE_URL ??
      viteEnv?.VITE_API_ORIGIN ??
      ''
  )
    .trim()
    .replace(/\/+$/, '');
  if (rawOverride) {
    return rawOverride.endsWith('/api') ? rawOverride : `${rawOverride}/api`;
  }
  if (typeof window !== 'undefined') {
    const host = window.location.hostname.toLowerCase();
    if (host === 'sirwise5491.pinet.com' || host === 'sirwise-testnet.vercel.app') {
      return 'https://sirwise-testnet.vercel.app/api';
    }
    if (host === 'sirwisexa1186.pinet.com' || host === 'sirwise.vercel.app' || host.endsWith('.pinet.com')) {
      return 'https://sirwise.vercel.app/api';
    }
    if (host.endsWith('.vercel.app')) {
      return `https://${host}/api`;
    }
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host.endsWith('.run.app') ||
      host.endsWith('.googleusercontent.com')
    ) {
      return '/api';
    }
  }
  return 'https://sirwise.vercel.app/api';
}

const IS_PI_SANDBOX = resolvePiSandboxMode();
const API_BASE = resolveApiBase();
const API_BASE_URL = API_BASE.replace(/\/api$/, '') || 'https://sirwise.vercel.app';

export default function App() {
  const { isInstallable, isInstalled, install } = usePWAInstall();

  // Navigation tab states: 'marketplace' | 'downloads' | 'professor' | 'compliance' | 'privacy' | 'terms'
  const [currentTab, setCurrentTab] = useState<'marketplace' | 'downloads' | 'professor' | 'compliance' | 'privacy' | 'terms'>('marketplace');
  const [marketCategory, setMarketCategory] = useState<'all' | 'courses' | 'ebooks' | 'templates' | 'saas' | 'assets' | 'consulting'>('all');

  // Products state (initialized IMMEDIATELY with all 8 official products to guarantee instant mobile/desktop rendering)
  const [programmesList, setProgrammesList] = useState<DigitalProduct[]>(OFFICIAL_PRODUCTS);

  // Per-product signed download tokens issued strictly by verified /api/pi/complete
  const [downloadTokens, setDownloadTokens] = useState<Record<string, { paymentId: string; token: string }>>(() => {
    try {
      const stored = localStorage.getItem('sirwise_download_tokens');
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch (e) {}
    return {};
  });

  // Unlocked products tracking: strictly requires matching verified token & paymentId
  const [unlockedProductIds, setUnlockedProductIds] = useState<string[]>(() => {
    try {
      const stored = localStorage.getItem('sirwise_unlocked_products');
      const storedTokensRaw = localStorage.getItem('sirwise_download_tokens');
      const storedTokens = storedTokensRaw ? JSON.parse(storedTokensRaw) : {};
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) {
          const valid = parsed.filter(
            (id) => typeof id === 'string' && storedTokens?.[id]?.token && storedTokens?.[id]?.paymentId
          );
          if (valid.length !== parsed.length) {
            localStorage.setItem('sirwise_unlocked_products', JSON.stringify(valid));
          }
          return valid;
        }
      }
    } catch (e) {}
    return [];
  });

  const [downloadingProductId, setDownloadingProductId] = useState<string | null>(null);
  const [downloadNotice, setDownloadNotice] = useState<string>('');
  const [activeDownloadModal, setActiveDownloadModal] = useState<{
    product: DigitalProduct;
    filename: string;
    sizeKb: string;
    attachmentUrl: string;
    inlineUrl: string;
    blobUrl: string;
  } | null>(null);

  const isProductUnlockedCheck = (productId: string) =>
    unlockedProductIds.includes(productId) &&
    Boolean(downloadTokens[productId]?.token && downloadTokens[productId]?.paymentId);

  const verifiedUnlockedIds = unlockedProductIds.filter((id) =>
    Boolean(downloadTokens[id]?.token && downloadTokens[id]?.paymentId)
  );

  // Active verified user session state
  const [currentUser, setCurrentUser] = useState<UserProfile>(() => {
    const stored = localStorage.getItem('sirwise_hub_user');
    if (stored) {
      try {
        const parsed = JSON.parse(stored);
        const nameStr = String(parsed?.name || '').trim();
        const emailStr = String(parsed?.email || '').trim();
        const phoneStr = String(parsed?.phone || '').trim();
        if (
          !emailStr ||
          !emailStr.includes('@') ||
          emailStr.endsWith('.store') ||
          emailStr.includes('example.com') ||
          /\budo\b/i.test(nameStr) ||
          (phoneStr && !/^\+\d/.test(phoneStr)) ||
          phoneStr === 'PI-BROWSER-AUTH'
        ) {
          localStorage.removeItem('sirwise_hub_user');
        } else {
          return { ...parsed, isLoggedIn: true };
        }
      } catch (e) {
        localStorage.removeItem('sirwise_hub_user');
      }
    }
    return {
      email: '',
      name: '',
      phone: '',
      country: '',
      isLoggedIn: false,
      role: 'buyer'
    };
  });

  const isAdmin = currentUser.role === 'admin' || currentUser.email.toLowerCase() === 'goyedagosmessenterprise@gmail.com';

  // Admin and inactivity lockout tracking (Bearer token held strictly in React memory)
  const [adminPassword, setAdminPassword] = useState('');
  const [adminPasswordConfirm, setAdminPasswordConfirm] = useState('');
  const [adminSetupRequired, setAdminSetupRequired] = useState(false);
  const [isSubmittingAdminAuth, setIsSubmittingAdminAuth] = useState(false);
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [adminError, setAdminError] = useState('');
  const [adminPanelOpen, setAdminPanelOpen] = useState(false);
  const [adminLoggedIn, setAdminLoggedIn] = useState(false);
  const [adminActiveTab, setAdminActiveTab] = useState<'a2u' | 'transactions' | 'users' | 'products' | 'fraud' | 'logs'>('a2u');
  const [inactivityTimer, setInactivityTimer] = useState(180); // 3 minutes lockout
  const timerRef = useRef<NodeJS.Timeout | null>(null);

  // Admin App-to-User (A2U) Testnet payout states
  const [a2uRecipientUid, setA2uRecipientUid] = useState('');
  const [a2uAmount, setA2uAmount] = useState('0.1');
  const [a2uMemo, setA2uMemo] = useState('SIRWISE A2U test reward');
  const [isSendingA2u, setIsSendingA2u] = useState(false);
  const a2uSendLockRef = useRef(false);
  const [a2uCopiedUid, setA2uCopiedUid] = useState(false);
  const [a2uResult, setA2uResult] = useState<{
    success: boolean;
    status: string;
    paymentId?: string;
    txid?: string;
    recipientUid?: string;
    toAddress?: string;
    amount?: number;
    memo?: string;
    error?: string;
    idempotent?: boolean;
  } | null>(null);
  const [a2uStatus, setA2uStatus] = useState<{
    apiKeyConfigured: boolean;
    walletSeedConfigured: boolean;
    walletPublicKeyMasked: string;
    testnetOnly: boolean;
    horizonUrl: string;
    uniqueCompletedUids: string[];
    uniqueCount: number;
    targetCount: number;
    checklistWallets?: Array<{ walletAddress: string; mappedUid: string | null; source: string | null }>;
    payments: Array<{
      id: string;
      paymentId?: string;
      txid?: string;
      recipientUid: string;
      toAddress?: string;
      amount: number;
      memo: string;
      status: string;
      error?: string;
      createdAt: string;
    }>;
  } | null>(null);
  const [isLoadingA2uStatus, setIsLoadingA2uStatus] = useState(false);

  // Admin Testnet A2U (4-Wallet Checklist) sequential runner state
  const [a2uBatchRows, setA2uBatchRows] = useState<Array<{ walletAddress: string; uid: string; amount: string; memo: string }>>([
    { walletAddress: 'GBR7O2QKRZLBBFHZHUUUL46J3CHBVMSOMVGYEHTURVUDGAXP3EJOUF5G', uid: '', amount: '0.1', memo: 'SIRWISE A2U test 1' },
    { walletAddress: 'GA4BF2UCNWRZZL4YZ6ZJKPGNGQFTPINZX6NRKC6CUSRGTTZR5XRNEFEB', uid: '', amount: '0.1', memo: 'SIRWISE A2U test 2' },
    { walletAddress: 'GDDKVBHBAGOGMNQVJPFG4DJMMLSN7ROL2JGWTY63Q3UWF2J45PIRXBXZ', uid: '', amount: '0.1', memo: 'SIRWISE A2U test 3' },
    { walletAddress: 'GA6Y5M76DH6V5CIBRCDF4TWYTS2UKWB4AXX2OW25L6JV6QTNAL2ZFMIG', uid: '', amount: '0.1', memo: 'SIRWISE A2U test 4' },
  ]);
  const [a2uBatchPassword, setA2uBatchPassword] = useState('');
  const [isRunningA2uBatch, setIsRunningA2uBatch] = useState(false);
  const a2uBatchLockRef = useRef(false);
  const [linkingRowIdx, setLinkingRowIdx] = useState<number | null>(null);
  const [isCheckingReadiness, setIsCheckingReadiness] = useState(false);
  const [a2uReadiness, setA2uReadiness] = useState<{
    mappedCount: number;
    unmappedCount: number;
    checklistCount: number;
    uniqueCompletedA2UCount: number;
    targetUniqueA2UCount: number;
    progressLabel: string;
    wallets: Array<{
      walletAddress: string;
      status: 'MAPPED' | 'UNMAPPED';
      mappedUid: string | null;
      username: string | null;
      source: string | null;
    }>;
  } | null>(null);
  const [a2uMappingNotice, setA2uMappingNotice] = useState<{
    type: 'success' | 'error';
    message: string;
    rowIdx?: number;
  } | null>(null);
  const [a2uBatchReport, setA2uBatchReport] = useState<{
    success: boolean;
    error?: string;
    completedCount?: number;
    skippedCount?: number;
    failedCount?: number;
    totalCount?: number;
    cleanedIncompletePayments?: Array<{ paymentId: string; action: string; txid?: string; status: number }>;
    results?: Array<{
      walletAddress: string | null;
      uid: string | null;
      amount: number;
      memo: string;
      paymentId: string | null;
      txid: string | null;
      status: 'completed' | 'failed' | 'skipped';
      error: string | null;
    }>;
  } | null>(null);

  // Server data states for Admin Panel
  const [adminUsers, setAdminUsers] = useState<VerifiedUserRecord[]>([]);
  const [adminLogs, setAdminLogs] = useState<AuditLog[]>([]);
  const [adminDownloads, setAdminDownloads] = useState<any[]>([]);
  const [isLoadingAdminRecords, setIsLoadingAdminRecords] = useState(false);

  // Form input values in SECURE PAYMENT PORTAL
  const [billingEmail, setBillingEmail] = useState('');
  const [billingName, setBillingName] = useState('');
  const [billingPhone, setBillingPhone] = useState('');
  const [billingCountry, setBillingCountry] = useState('Nigeria');
  const [selectedGateway, setSelectedGateway] = useState<'pi_testnet'>('pi_testnet');

  // Selected verification product state
  const [selectedProduct, setSelectedProduct] = useState<DigitalProduct | null>(null);
  const [checkoutModalOpen, setCheckoutModalOpen] = useState(false);
  const [isSubmittingCheckout, setIsSubmittingCheckout] = useState(false);
  const [checkoutStatus, setCheckoutStatus] = useState<{ success?: boolean; message?: string } | null>(null);

  // Active AI Professor chat
  const [chatPrompt, setChatPrompt] = useState('');
  const [chatHistory, setChatHistory] = useState<{ role: 'user' | 'model'; text: string }[]>([
    { role: 'model', text: 'Welcome to the SIRWISE Global Digital Knowledge Hub. I am your AI Professor. Ask me anything about our executive MBA digital acceleration program, sovereign wealth guides, cloud ledgers, venture pitch frameworks, or valuation models.' }
  ]);
  const [isChatLoading, setIsChatLoading] = useState(false);

  // Logo taps tracker for secret gateway trigger (7 taps within 2s)
  const [logoTaps, setLogoTaps] = useState(0);
  const logoTapCountRef = useRef(0);
  const logoTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Pi Browser & App Studio Authenticated Identity (App Studio preferred when available, fallback to Pi.authenticate)
  const [piAuthUser, setPiAuthUser] = useState<{
    uid: string;
    username: string;
    walletAddress?: string;
    walletMapped?: boolean;
  } | null>(() => {
    try {
      const saved = localStorage.getItem('sirwise_pi_user');
      if (saved) {
        const parsed = JSON.parse(saved);
        const ageMs = Date.now() - (Number(parsed?.verifiedAt) || 0);
        if ((parsed?.uid || parsed?.username) && ageMs < 24 * 60 * 60 * 1000) {
          return {
            uid: parsed?.uid ? String(parsed.uid) : '',
            username: parsed?.username ? String(parsed.username) : 'Pioneer',
            ...(parsed?.walletAddress ? { walletAddress: String(parsed.walletAddress) } : {}),
            ...(typeof parsed?.walletMapped === 'boolean' ? { walletMapped: parsed.walletMapped } : {}),
          };
        }
        localStorage.removeItem('sirwise_pi_user');
      }
    } catch {}
    return null;
  });
  const [isPiAuthenticating, setIsPiAuthenticating] = useState(false);
  const [piNotice, setPiNotice] = useState('');
  const [currentPaymentId, setCurrentPaymentId] = useState<string | null>(null);
  const [paymentStatus, setPaymentStatus] = useState<string | null>(null);
  const piInitPromiseRef = useRef<Promise<boolean> | null>(null);
  const piInitVerifiedRef = useRef(false);
  const piAuthInFlightRef = useRef(false);
  const piAuthPromiseRef = useRef<Promise<{ uid: string; username: string } | null> | null>(null);
  const activePaymentIdRef = useRef<string | null>(null);
  const activePaymentTsRef = useRef<number>(0);
  const approvedPaymentIdsRef = useRef<Set<string>>(new Set());
  const approveInFlightRef = useRef<Map<string, Promise<void>>>(new Map());
  const incompleteRecoveryPromiseRef = useRef<Promise<void> | null>(null);
  const noticeShownRef = useRef<boolean>(false);

  // True only after Pi.init() receives a Pi Browser / App Studio host bridge response (never user-agent)
  const [isPiBrowser, setIsPiBrowser] = useState<boolean>(false);

  const [developerNotice, setDeveloperNotice] = useState('');

  // Sync client routes dynamically with URL
  const navigateTo = (path: string) => {
    window.history.pushState({}, '', path);
    handleRouteSync(path);
  };

  const handleRouteSync = (pathname: string) => {
    const cleanPath = pathname.toLowerCase().replace(/\/$/, '') || '/';
    
    if (cleanPath === '/downloads') {
      setCurrentTab('downloads');
      setAdminPanelOpen(false);
    } else if (cleanPath === '/ai-professor') {
      setCurrentTab('professor');
      setAdminPanelOpen(false);
    } else if (cleanPath === '/compliance' || cleanPath === '/compliance-protocol') {
      setCurrentTab('compliance');
      setAdminPanelOpen(false);
    } else if (cleanPath === '/privacy') {
      setCurrentTab('privacy');
      setAdminPanelOpen(false);
    } else if (cleanPath === '/terms-of-service' || cleanPath === '/terms') {
      setCurrentTab('terms');
      setAdminPanelOpen(false);
    } else if (cleanPath === '/admin' || cleanPath.startsWith('/admin/')) {
      setAdminPanelOpen(true);
    } else if (cleanPath === '/courses') {
      setCurrentTab('marketplace');
      setMarketCategory('courses');
      setAdminPanelOpen(false);
    } else if (cleanPath === '/ebooks') {
      setCurrentTab('marketplace');
      setMarketCategory('ebooks');
      setAdminPanelOpen(false);
    } else if (cleanPath === '/templates') {
      setCurrentTab('marketplace');
      setMarketCategory('templates');
      setAdminPanelOpen(false);
    } else if (cleanPath === '/saas') {
      setCurrentTab('marketplace');
      setMarketCategory('saas');
      setAdminPanelOpen(false);
    } else if (cleanPath === '/assets') {
      setCurrentTab('marketplace');
      setMarketCategory('assets');
      setAdminPanelOpen(false);
    } else if (cleanPath === '/consulting') {
      setCurrentTab('marketplace');
      setMarketCategory('consulting');
      setAdminPanelOpen(false);
    } else {
      setCurrentTab('marketplace');
      setAdminPanelOpen(false);
    }
  };

  // Listen to popstate and route changes on mount
  useEffect(() => {
    handleRouteSync(window.location.pathname);
    const onPopState = () => handleRouteSync(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Sync products dynamically if API available
  useEffect(() => {
    fetch(`${API_BASE}/pi?action=products`)
      .then(res => {
        if (!res.ok) throw new Error('API products not ready');
        return res.json();
      })
      .then(data => {
        if (Array.isArray(data) && data.length > 0) {
          setProgrammesList(data);
        }
      })
      .catch(() => {});
  }, []);

  const clearAllPaymentState = () => {
    activePaymentIdRef.current = null;
    activePaymentTsRef.current = 0;
    setCurrentPaymentId(null);
    setPaymentStatus(null);
    setIsSubmittingCheckout(false);
    const staleKeys = [
      'pi_paymentId',
      'pi_payment',
      'pi_payment_id',
      'paymentId',
      'sirwise_paymentId',
      'sirwise_pending_payment',
      'sirwise_last_payment_id',
      'sirwise_payment_ts',
      'sirwise_payment_status',
    ];
    for (const k of staleKeys) {
      try { localStorage.removeItem(k); } catch {}
      try { sessionStorage.removeItem(k); } catch {}
    }
  };

  // Automatically purge any expired (>5 min) or cancelled/expired cached payment state on page load
  useEffect(() => {
    const fiveMinutesMs = 5 * 60 * 1000;
    try {
      const rawPayment = localStorage.getItem('pi_payment') || localStorage.getItem('sirwise_pending_payment');
      const rawId = localStorage.getItem('pi_paymentId') || localStorage.getItem('sirwise_paymentId');
      const rawStatus = String(localStorage.getItem('sirwise_payment_status') || '').toLowerCase();
      const rawTs = Number(localStorage.getItem('sirwise_payment_ts') || 0);

      let expired = false;
      if (rawPayment) {
        try {
          const parsed = JSON.parse(rawPayment);
          const status = String(parsed?.status || rawStatus || '').toLowerCase();
          const ts = Number(parsed?.timestamp || parsed?.createdAt || rawTs || 0);
          if (status === 'expired' || status === 'cancelled' || !ts || Date.now() - ts > fiveMinutesMs) {
            expired = true;
          }
        } catch {
          expired = true;
        }
      } else if (rawId) {
        if (rawStatus === 'expired' || rawStatus === 'cancelled' || !rawTs || Date.now() - rawTs > fiveMinutesMs) {
          expired = true;
        }
      } else if (rawStatus === 'expired' || rawStatus === 'cancelled') {
        expired = true;
      }

      if (expired || rawId || rawPayment) {
        clearAllPaymentState();
      }
    } catch {
      clearAllPaymentState();
    }
    setPiNotice('');
  }, []);

  const recordVerifiedUnlock = (productId: string, paymentId?: string, downloadToken?: string) => {
    if (!productId || productId === 'admin-testnet-diagnostic') return;
    setUnlockedProductIds((prev) => {
      const updated = Array.from(new Set([...prev, productId]));
      try { localStorage.setItem('sirwise_unlocked_products', JSON.stringify(updated)); } catch {}
      return updated;
    });
    if (paymentId || downloadToken) {
      setDownloadTokens((prev) => {
        const updated = {
          ...prev,
          [productId]: {
            paymentId: paymentId || prev[productId]?.paymentId || '',
            token: downloadToken || prev[productId]?.token || '',
          },
        };
        try { localStorage.setItem('sirwise_download_tokens', JSON.stringify(updated)); } catch {}
        return updated;
      });
    }
  };

  const getAuthorizedDownloadUrl = (product: DigitalProduct, inline = false) => {
    const filename = product.downloadUrl.split('/').pop() || 'package.pdf';
    const tok = downloadTokens[product.id];
    const params = new URLSearchParams({
      file: filename,
      productId: product.id,
    });
    if (tok?.paymentId) params.set('paymentId', tok.paymentId);
    if (tok?.token) params.set('token', tok.token);
    if (inline) params.set('inline', '1');
    return `${API_BASE}/download?${params.toString()}`;
  };

  const revokeProductUnlock = (productId: string) => {
    setUnlockedProductIds((prev) => {
      const next = prev.filter((id) => id !== productId);
      try { localStorage.setItem('sirwise_unlocked_products', JSON.stringify(next)); } catch {}
      return next;
    });
    setDownloadTokens((prev) => {
      const next = { ...prev };
      delete next[productId];
      try { localStorage.setItem('sirwise_download_tokens', JSON.stringify(next)); } catch {}
      return next;
    });
  };

  const closeActiveDownloadModal = () => {
    if (activeDownloadModal?.blobUrl) {
      try { URL.revokeObjectURL(activeDownloadModal.blobUrl); } catch {}
    }
    setActiveDownloadModal(null);
  };

  const handleProductDownload = async (
    e: React.MouseEvent<HTMLAnchorElement>,
    product: DigitalProduct
  ) => {
    e.preventDefault();
    const filename = product.downloadUrl.split('/').pop() || 'package.pdf';
    const attachmentUrl = getAuthorizedDownloadUrl(product, false);
    const inlineUrl = getAuthorizedDownloadUrl(product, true);

    setDownloadNotice('');
    setDownloadingProductId(product.id);
    try {
      const res = await fetch(attachmentUrl, {
        method: 'GET',
        credentials: 'include',
      });

      if (res.status === 403) {
        revokeProductUnlock(product.id);
        setDownloadNotice('Download locked — please complete verified Pi payment for this package first.');
        return;
      }

      if (!res.ok) {
        setDownloadNotice('Unable to retrieve package right now. Please tap Download again.');
        return;
      }

      const buffer = await res.arrayBuffer();
      if (!buffer || buffer.byteLength < 1024) {
        setDownloadNotice('Package download verification failed. Please retry.');
        return;
      }

      const pdfBlob = new Blob([buffer], { type: 'application/pdf' });
      const blobUrl = URL.createObjectURL(pdfBlob);

      // Trigger automatic browser download
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = filename;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);

      if (activeDownloadModal?.blobUrl) {
        try { URL.revokeObjectURL(activeDownloadModal.blobUrl); } catch {}
      }

      setActiveDownloadModal({
        product,
        filename,
        sizeKb: `${(buffer.byteLength / 1024).toFixed(1)} KB`,
        attachmentUrl,
        inlineUrl,
        blobUrl,
      });
    } catch (err) {
      console.error('Download fetch error:', err);
      setDownloadNotice('Network error while preparing PDF download. Opening direct download options.');
      setActiveDownloadModal({
        product,
        filename,
        sizeKb: product.fileSize,
        attachmentUrl,
        inlineUrl,
        blobUrl: '',
      });
    } finally {
      setDownloadingProductId(null);
    }
  };

  // Handle incomplete payments: resolve via unified server /api/payments/incomplete (completes if txid exists, cancels otherwise)
  const onIncompletePaymentFound = async (payment: any) => {
    const paymentId = String(payment?.identifier || '').trim();
    const txid = String(payment?.transaction?.txid || '').trim();
    console.warn('Incomplete Pi payment detected:', { paymentId, txid: txid || null, status: payment?.status });

    const recoveryPromise = (async () => {
      if (!paymentId) {
        clearAllPaymentState();
        return;
      }

      const incompleteUrl = `${API_BASE}/payments/incomplete`;
      try {
        const res = await fetch(incompleteUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'incomplete',
            paymentId,
            ...(txid ? { txid } : {}),
            ...(piAuthUser?.uid ? { userUid: piAuthUser.uid } : {}),
          }),
        });
        const rawText = await res.text().catch(() => '');
        let data: any = {};
        try {
          data = rawText ? JSON.parse(rawText) : {};
        } catch {}

        if (!res.ok) {
          console.error('Incomplete Pi payment handling failed:', {
            paymentId,
            url: incompleteUrl,
            status: res.status,
            responseBody: rawText.slice(0, 400),
          });
        } else if (
          data?.success &&
          data?.verified === true &&
          data?.productId &&
          data.productId !== 'admin-testnet-diagnostic'
        ) {
          recordVerifiedUnlock(data.productId, data.paymentId || paymentId, data.downloadToken);
          if (data.user) {
            setCurrentUser({ ...data.user, isLoggedIn: true, role: 'buyer' });
            try {
              localStorage.setItem('sirwise_hub_user', JSON.stringify({ ...data.user, isLoggedIn: true }));
            } catch {}
          }
          setPiNotice('Previous incomplete Pi payment was verified and recovered ✅');
        } else {
          console.log('Incomplete Pi payment cleared:', { paymentId, status: res.status, result: data?.status || 'CLEARED' });
        }
      } catch (err: any) {
        console.error('Incomplete Pi payment cleanup error:', {
          paymentId,
          url: incompleteUrl,
          error: err?.message || String(err),
        });
      } finally {
        clearAllPaymentState();
      }
    })();

    incompleteRecoveryPromiseRef.current = recoveryPromise;
    try {
      await recoveryPromise;
    } finally {
      if (incompleteRecoveryPromiseRef.current === recoveryPromise) {
        incompleteRecoveryPromiseRef.current = null;
      }
    }
  };

  // Wait for https://sdk.minepi.com/pi-sdk.js, run Pi.init({ version: "2.0", sandbox }), and race against host bridge response
  const ensurePiInit = async (interactive = false): Promise<boolean> => {
    if (typeof window === 'undefined') return false;

    if (piInitVerifiedRef.current) {
      setIsPiBrowser(true);
      return true;
    }

    if (!(window as any).Pi) {
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 100));
        if ((window as any).Pi) break;
      }
    }

    if (!(window as any).Pi) {
      setIsPiBrowser(false);
      return false;
    }

    if (!piInitPromiseRef.current) {
      console.log('[SIRWISE][pi-init]', { version: '2.0', sandbox: IS_PI_SANDBOX, apiBase: API_BASE });
      piInitPromiseRef.current = Promise.resolve((window as any).Pi.init({ version: "2.0", sandbox: IS_PI_SANDBOX }))
        .then(() => {
          piInitVerifiedRef.current = true;
          setIsPiBrowser(true);
          return true;
        })
        .catch((err: any) => {
          piInitPromiseRef.current = null;
          setIsPiBrowser(false);
          const msg = String(err?.message || err || '');
          if (msg && !msg.includes('timed out')) {
            console.warn("Pi.init unavailable:", msg);
          }
          return false;
        });
    }

    const waitMs = interactive ? 8000 : 4000;
    const ready = await Promise.race([
      piInitPromiseRef.current,
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), waitMs)),
    ]);

    setIsPiBrowser(ready);
    return ready;
  };

  // Non-blocking App Studio verification: POST ONLY { accessToken }, log-only on failure, NEVER blocks Pi payment
  const verifyAppStudioNonBlocking = async (accessToken: string): Promise<{ uid: string; username: string } | null> => {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3000);
      const res = await fetch('https://backend.appstudio-u7cm9zhmha0ruwv8.piappengine.com/pi/auth/v1/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accessToken }),
        signal: controller.signal,
      }).finally(() => clearTimeout(timeoutId));

      if (!res.ok) {
        console.log("AppStudio auth failed", res.status);
        return null;
      }

      const data = await res.json().catch(() => ({}));
      const verifiedUid = data?.user?.uid;
      const verifiedUsername = data?.user?.username;

      if (!verifiedUid || !verifiedUsername) {
        console.log("AppStudio auth failed", "Missing verified user identity");
        return null;
      }

      console.log("AppStudio auth sent");
      const appStudioUser = {
        uid: String(verifiedUid),
        username: String(verifiedUsername),
      };

      const payload = {
        type: 'PI_AUTH_SUCCESS',
        user: { uid: appStudioUser.uid },
        accessToken,
      };
      try { window.parent.postMessage(payload, '*'); } catch {}
      try { window.postMessage(payload, '*'); } catch {}

      return appStudioUser;
    } catch (err) {
      console.log("AppStudio auth failed", err);
      return null;
    }
  };

  // Unified Pi authentication -> keeps Pi.authenticate result; App Studio POST is strictly non-blocking
  const authenticateWithPi = async (interactive = false, scopes: string[] = ['username']) => {
    if (piAuthInFlightRef.current) {
      if (!interactive) {
        return piAuthPromiseRef.current ? piAuthPromiseRef.current : null;
      }
      if (piAuthPromiseRef.current) {
        await Promise.race([
          piAuthPromiseRef.current,
          new Promise((resolve) => setTimeout(resolve, 2500)),
        ]).catch(() => {});
      }
      if (piAuthInFlightRef.current && !scopes.includes('payments')) {
        return piAuthPromiseRef.current ? piAuthPromiseRef.current : null;
      }
    }

    const ready = await ensurePiInit(interactive);
    if (!(window as any).Pi || (!interactive && !ready)) {
      if (interactive) {
        setPiNotice("Open inside Pi Browser to sign in with Pi.");
      }
      return null;
    }

    let authPromise: Promise<{ uid: string; username: string } | null> | null = null;
    authPromise = (async () => {
      piAuthInFlightRef.current = true;
      setIsPiAuthenticating(true);
      setPiNotice('');
      try {
        const Pi = (window as any).Pi;
        const auth = await Pi.authenticate(scopes, onIncompletePaymentFound);
        const accessToken = auth?.accessToken;
        if (!accessToken) {
          throw new Error("Missing Pi accessToken");
        }

        // Start from Pi.authenticate identity (always works in Pi Browser even if App Studio backend fails)
        let resolvedUser = {
          uid: auth?.user?.uid ? String(auth.user.uid) : (scopes.includes('payments') ? '' : (piAuthUser?.uid || '')),
          username: auth?.user?.username ? String(auth.user.username) : (piAuthUser?.username || 'Pioneer'),
        };

        if (scopes.includes('payments')) {
          // Payment flow: never block PAY NOW waiting on App Studio; send verification in background
          void verifyAppStudioNonBlocking(accessToken).then((appStudioUser) => {
            if (appStudioUser) {
              setPiAuthUser(appStudioUser);
              try {
                localStorage.setItem(
                  'sirwise_pi_user',
                  JSON.stringify({ ...appStudioUser, verifiedAt: Date.now() })
                );
              } catch {}
            }
          });
        } else {
          const appStudioUser = await verifyAppStudioNonBlocking(accessToken);
          if (appStudioUser) {
            resolvedUser = appStudioUser;
          }
        }

        setPiAuthUser(resolvedUser);
        try {
          localStorage.setItem(
            'sirwise_pi_user',
            JSON.stringify({ ...resolvedUser, verifiedAt: Date.now() })
          );
        } catch {}

        // Non-blocking backend auth sync so any verified wallet_address -> uid mapping is persisted server-side
        void fetch(`${API_BASE}/pi?action=auth`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'auth', accessToken }),
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((authData) => {
            if (!authData?.user) return;
            const enrichedUser = {
              uid: String(authData.user.uid || resolvedUser.uid || ''),
              username: String(authData.user.username || resolvedUser.username || 'Pioneer'),
              ...(authData.user.walletAddress ? { walletAddress: String(authData.user.walletAddress) } : {}),
              walletMapped: Boolean(authData.user.walletAddress || authData.walletMapped),
            };
            setPiAuthUser(enrichedUser);
            try {
              localStorage.setItem(
                'sirwise_pi_user',
                JSON.stringify({ ...enrichedUser, verifiedAt: Date.now() })
              );
            } catch {}
          })
          .catch(() => {});

        return resolvedUser;
      } catch (err: any) {
        console.log("Pi.authenticate failed", err);
        if (interactive) {
          setPiNotice("Pi sign-in was cancelled or could not be completed.");
        }
        return null;
      } finally {
        if (piAuthPromiseRef.current === authPromise) {
          piAuthInFlightRef.current = false;
          piAuthPromiseRef.current = null;
        }
        setIsPiAuthenticating(false);
      }
    })();

    piAuthPromiseRef.current = authPromise;
    return authPromise;
  };

  // On page load: if window.Pi exists, await Pi.init({ version: "2.0" }) and auto-run Pi.authenticate(["username"], onIncompletePaymentFound)
  useEffect(() => {
    let cancelled = false;

    const runInitOnLoad = async () => {
      if (typeof window === 'undefined') return;
      const ready = await ensurePiInit(false);
      if (ready && !cancelled) {
        await authenticateWithPi(false, ['username']);
      }
    };

    runInitOnLoad();
    return () => {
      cancelled = true;
    };
  }, []);

  // Sign in with Pi button handler
  const handlePiAuth = async () => {
    await authenticateWithPi(true, ['username']);
  };

  // Pi Testnet (Sandbox) User-to-App (U2A) Payment execution — Test-Pi Only (PiNet + Vercel)
  const handlePiTestnetPayment = async () => {
    if (!selectedProduct) return;

    const prevPaymentId = activePaymentIdRef.current || currentPaymentId;
    const prevAgeMs = activePaymentTsRef.current ? Date.now() - activePaymentTsRef.current : Infinity;
    clearAllPaymentState();
    setPiNotice('');
    noticeShownRef.current = false;

    // Cancel any recent leftover in-session payment (<5m) before starting a new payment
    if (prevPaymentId && prevAgeMs < 5 * 60 * 1000) {
      const cancelUrl = `${API_BASE}/payments/cancel`;
      await Promise.race([
        fetch(cancelUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'cancel', paymentId: prevPaymentId }),
        })
          .then(async (r) => {
            if (!r.ok) {
              const body = await r.text().catch(() => '');
              console.warn('Previous payment cancel returned non-OK:', {
                paymentId: prevPaymentId,
                url: cancelUrl,
                status: r.status,
                responseBody: body.slice(0, 300),
              });
            }
          })
          .catch((err) => {
            console.warn('Previous payment cancel error:', { paymentId: prevPaymentId, error: err?.message || String(err) });
          }),
        new Promise((resolve) => setTimeout(resolve, 2500)),
      ]);
    }

    setIsSubmittingCheckout(true);

    try {
      const piInitReady = await ensurePiInit(true);
      if (!piInitReady || !(window as any).Pi || !(window as any).Pi.createPayment) {
        noticeShownRef.current = true;
        setPiNotice("Open this page inside Pi Browser to complete Pi payment.");
        return;
      }

      // Sign in via Pi.authenticate (payments scope) — NEVER blocked by App Studio verification
      const activeUser = await authenticateWithPi(true, ['username', 'payments']);
      if (!activeUser) {
        return;
      }

      // Wait briefly if Pi.authenticate triggered onIncompletePaymentFound recovery so retries are unblocked
      if (incompleteRecoveryPromiseRef.current) {
        await Promise.race([
          incompleteRecoveryPromiseRef.current,
          new Promise((resolve) => setTimeout(resolve, 5000)),
        ]).catch(() => {});
      }

      // Ensure zero stale localStorage payment state right before Pi.createPayment
      localStorage.removeItem('pi_paymentId');
      localStorage.removeItem('pi_payment');
      setCurrentPaymentId(null);
      setPaymentStatus(null);

      const Pi = (window as any).Pi;
      const testPiAmount = selectedProduct.pricePI || 1;
      // Never use manually typed billing name/email/phone for Pi payment — only App Studio / Pi.authenticate uid & username
      const piUid = activeUser.uid || undefined;
      const piUsername = activeUser.username || 'Pioneer';

      await Pi.createPayment({
        amount: testPiAmount,
        memo: `SIRWISE Test: ${selectedProduct.name}`.slice(0, 28),
        metadata: {
          productId: selectedProduct.id,
          isTestnet: IS_PI_SANDBOX,
          appletId: "b4e2e629-1b9d-44d2-9e47-2e2b931c8f3f"
        },
      }, {
        onReadyForServerApproval: async (rawPaymentId: string) => {
          const paymentId = String(rawPaymentId || '').trim();
          if (!paymentId) return;
          if (approvedPaymentIdsRef.current.has(paymentId)) {
            return;
          }
          const existingInFlight = approveInFlightRef.current.get(paymentId);
          if (existingInFlight) {
            return existingInFlight;
          }

          const runApprove = (async () => {
            activePaymentIdRef.current = paymentId;
            activePaymentTsRef.current = Date.now();
            setCurrentPaymentId(paymentId);
            setPaymentStatus('approving');
            const approveUrl = `${API_BASE}/payments/approve`;
            console.log('Approve called', { paymentId, url: approveUrl, apiBaseUrl: API_BASE_URL, sandbox: IS_PI_SANDBOX });

            const controller = new AbortController();
            const approveTimer = setTimeout(() => controller.abort(), 16000);
            let res: Response;
            try {
              res = await fetch(approveUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  action: 'approve',
                  paymentId,
                  ...(piUid ? { userUid: piUid } : {}),
                  productId: selectedProduct.id,
                }),
                signal: controller.signal,
              });
            } catch (err: any) {
              clearTimeout(approveTimer);
              console.error('Approve failed (timeout/network)', {
                paymentId,
                url: approveUrl,
                error: err?.message || String(err),
              });
              if (!noticeShownRef.current) {
                noticeShownRef.current = true;
                setPiNotice(`Approval request timed out or failed (${err?.name === 'AbortError' ? 'timeout' : 'network'}). Tap PAY NOW again for fresh payment.`);
              }
              throw err;
            } finally {
              clearTimeout(approveTimer);
            }

            const rawBody = await res.text().catch(() => '');
            let data: any = {};
            try {
              data = rawBody ? JSON.parse(rawBody) : {};
            } catch {}

            if (!res.ok || !data?.success) {
              const rawMsg = data?.error || `HTTP ${res.status}`;
              console.error('Approve failed', {
                paymentId,
                url: approveUrl,
                status: res.status,
                responseBody: rawBody.slice(0, 500),
              });
              if (res.status === 404 || res.status === 400 || res.status === 403) {
                clearAllPaymentState();
              }
              if (!noticeShownRef.current) {
                noticeShownRef.current = true;
                setPiNotice(`Approval failed (${res.status}): ${rawMsg}. Tap PAY NOW again for fresh payment.`);
              }
              throw new Error(rawMsg);
            }
            approvedPaymentIdsRef.current.add(paymentId);
            setPiNotice('');
            noticeShownRef.current = false;
            setPaymentStatus('approved');
            console.log('Approve success', { paymentId, status: res.status });
          })();

          approveInFlightRef.current.set(paymentId, runApprove);
          try {
            await runApprove;
          } finally {
            approveInFlightRef.current.delete(paymentId);
          }
        },
        onReadyForServerCompletion: async (rawPaymentId: string, rawTxid: string) => {
          const paymentId = String(rawPaymentId || '').trim();
          const txid = String(rawTxid || '').trim();
          activePaymentIdRef.current = null;
          activePaymentTsRef.current = 0;
          setCurrentPaymentId(null);
          setPaymentStatus('completing');
          const completeUrl = `${API_BASE}/payments/complete`;
          try {
            const res = await fetch(completeUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'complete',
                paymentId,
                txid,
                ...(piUid ? { userUid: piUid } : {}),
                productId: selectedProduct.id,
                name: piUsername,
                email: billingEmail.trim() || undefined,
              }),
            });
            const rawBody = await res.text().catch(() => '');
            let data: any = {};
            try {
              data = rawBody ? JSON.parse(rawBody) : {};
            } catch {}

            if (res.ok && data?.success && data?.verified === true) {
              const targetProductId = data.productId || selectedProduct.id;
              recordVerifiedUnlock(targetProductId, data.paymentId || paymentId, data.downloadToken);
              setPaymentStatus('completed');
              setCheckoutStatus({ success: true, message: 'TRANSACTION VERIFIED ✅' });
              if (data.user) {
                setCurrentUser({ ...data.user, isLoggedIn: true, role: 'buyer' });
                try { localStorage.setItem('sirwise_hub_user', JSON.stringify({ ...data.user, isLoggedIn: true })); } catch {}
              }
            } else {
              console.error('Pi complete failed', {
                paymentId,
                txid,
                url: completeUrl,
                status: res.status,
                responseBody: rawBody.slice(0, 500),
              });
              if (!noticeShownRef.current) {
                noticeShownRef.current = true;
                setPiNotice(`Completion verification failed (${res.status}): ${data?.error || 'Verification rejected'}. Tap PAY NOW again for fresh payment.`);
              }
            }
          } catch (err: any) {
            console.error('Pi complete request error:', {
              paymentId,
              txid,
              url: completeUrl,
              error: err?.message || String(err),
            });
            if (!noticeShownRef.current) {
              noticeShownRef.current = true;
              setPiNotice('Network error while confirming completion. Reopen in Pi Browser to resume automatically.');
            }
          } finally {
            clearAllPaymentState();
          }
        },
        onCancel: async (paymentId: string) => {
          console.warn('Pi payment cancelled by user:', { paymentId });
          clearAllPaymentState();
          if (paymentId) {
            const cancelUrl = `${API_BASE}/payments/cancel`;
            try {
              const res = await fetch(cancelUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'cancel', paymentId }),
              });
              if (!res.ok) {
                const body = await res.text().catch(() => '');
                console.error('Pi cancel endpoint failed:', { paymentId, url: cancelUrl, status: res.status, responseBody: body.slice(0, 300) });
              }
            } catch (err: any) {
              console.error('Pi cancel request error:', { paymentId, url: cancelUrl, error: err?.message || String(err) });
            }
          }
        },
        onError: (error: any, payment?: any) => {
          console.error('Pi payment SDK error:', {
            paymentId: payment?.identifier || activePaymentIdRef.current || null,
            error: error?.message || error,
            payment,
          });
          clearAllPaymentState();
          if (!noticeShownRef.current) {
            noticeShownRef.current = true;
            setPiNotice(`Pi payment error: ${error?.message || 'Cancelled or expired'}. Tap PAY NOW again for fresh payment.`);
          }
        },
      });
    } catch (err: any) {
      console.error('Pi Payment flow exception:', {
        paymentId: activePaymentIdRef.current || null,
        error: err?.message || err,
      });
      clearAllPaymentState();
      if (!noticeShownRef.current) {
        noticeShownRef.current = true;
        setPiNotice("Tap PAY NOW again for fresh payment");
      }
    } finally {
      setIsSubmittingCheckout(false);
    }
  };

  // Admin-Only Pi Testnet Payment Test (1 Test-Pi, never unlocks storefront items)
  const handleAdminPiTestnetTest = async () => {
    setDeveloperNotice("Initializing Admin Pi Testnet payment test...");
    await ensurePiInit(true);
    if ((window as any).Pi?.createPayment) {
      try {
        const activeUser = await authenticateWithPi(true, ['username', 'payments']);
        if (!activeUser) {
          setDeveloperNotice("Pi authentication was not completed.");
          return;
        }
        if (incompleteRecoveryPromiseRef.current) {
          await Promise.race([
            incompleteRecoveryPromiseRef.current,
            new Promise((resolve) => setTimeout(resolve, 5000)),
          ]).catch(() => {});
        }
        const Pi = (window as any).Pi;
        await Pi.createPayment({
          amount: 1,
          memo: "sirwise testnet payment test",
          metadata: { isTestnet: IS_PI_SANDBOX, adminTest: true }
        }, {
          onReadyForServerApproval: async (paymentId: string) => {
            const approveUrl = `${API_BASE}/payments/approve`;
            console.log('Admin Approve called', { paymentId, url: approveUrl });
            const res = await fetch(approveUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'approve',
                paymentId,
                ...(activeUser.uid ? { userUid: activeUser.uid } : {}),
                productId: 'admin-testnet-diagnostic',
              }),
            });
            const rawBody = await res.text().catch(() => '');
            let data: any = {};
            try { data = rawBody ? JSON.parse(rawBody) : {}; } catch {}
            if (!res.ok || !data?.success) {
              const msg = data?.error || `HTTP ${res.status}`;
              console.error('Admin Approve failed', { paymentId, url: approveUrl, status: res.status, responseBody: rawBody.slice(0, 400) });
              throw new Error(msg);
            }
            console.log('Admin Approve success', { paymentId, status: res.status });
          },
          onReadyForServerCompletion: async (paymentId: string, txid: string) => {
            const completeUrl = `${API_BASE}/payments/complete`;
            const res = await fetch(completeUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'complete',
                paymentId,
                txid,
                ...(activeUser.uid ? { userUid: activeUser.uid } : {}),
                productId: 'admin-testnet-diagnostic',
                email: 'goyedagosmessenterprise@gmail.com',
                name: 'Ifiok Enyiema',
              }),
            });
            const rawBody = await res.text().catch(() => '');
            let data: any = {};
            try { data = rawBody ? JSON.parse(rawBody) : {}; } catch {}
            if (res.ok && data?.success && data?.verified) {
              setDeveloperNotice(`Admin Testnet Payment Completed ✅ (txid: ${txid}). Storefront products remain untouched.`);
            } else {
              console.error('Admin Complete failed', { paymentId, txid, url: completeUrl, status: res.status, responseBody: rawBody.slice(0, 400) });
              setDeveloperNotice(`Admin Testnet completion failed (${res.status}): ${data?.error || 'Verification rejected'}`);
            }
          },
          onCancel: async (paymentId: string) => {
            console.warn('Admin Testnet payment cancelled:', { paymentId });
            if (paymentId) {
              await fetch(`${API_BASE}/payments/cancel`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'cancel', paymentId })
              }).catch(() => {});
            }
            setDeveloperNotice("Admin Testnet payment was cancelled.");
          },
          onError: (error: any, payment?: any) => {
            console.error('Admin Testnet payment SDK error:', { paymentId: payment?.identifier || null, error: error?.message || error });
            setDeveloperNotice(`Admin Testnet payment error: ${error?.message || 'Unknown error'}`);
          }
        });
        return;
      } catch (err: any) {
        setDeveloperNotice(`Admin Testnet payment error: ${err?.message || 'Unknown error'}`);
        return;
      }
    }

    // Outside Pi Browser: check server configuration status cleanly without spoofing payments
    try {
      const res = await fetch(`${API_BASE}/pi?action=config`);
      const cfg = await res.json().catch(() => ({}));
      const configured = Boolean(cfg?.PI_API_KEY_CONFIGURED || cfg?.PI_NETWORK_API_KEY_CONFIGURED);
      setDeveloperNotice(
        configured
          ? "Server PI_API_KEY is configured ✅. Open /admin inside Pi Browser to test a live 1 Test-Pi U2A payment."
          : "PI_API_KEY is not configured on the server yet. Add it in Vercel/hosting environment variables, then open /admin inside Pi Browser."
      );
    } catch {
      setDeveloperNotice("Open /admin inside Pi Browser to run a live 1 Test-Pi U2A payment check.");
    }
  };

  // Handle Logo Tap Trigger (7 fast taps within 2s opens Admin Console at /admin)
  const handleLogoTap = (e: React.MouseEvent<HTMLElement>) => {
    e.stopPropagation();
    if (logoTapTimerRef.current) {
      clearTimeout(logoTapTimerRef.current);
      logoTapTimerRef.current = null;
    }

    const next = logoTapCountRef.current + 1;
    if (next >= 7) {
      logoTapCountRef.current = 0;
      setLogoTaps(0);
      navigateTo('/admin');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    logoTapCountRef.current = next;
    setLogoTaps(next);
    logoTapTimerRef.current = setTimeout(() => {
      logoTapCountRef.current = 0;
      setLogoTaps(0);
      logoTapTimerRef.current = null;
    }, 2000);
  };

  useEffect(() => {
    return () => {
      if (logoTapTimerRef.current) {
        clearTimeout(logoTapTimerRef.current);
      }
    };
  }, []);

  // Check whether Admin Password env or claimed credential exists
  useEffect(() => {
    if (!adminPanelOpen || adminLoggedIn) return;
    fetch(`${API_BASE}/pi?action=admin-auth-status`)
      .then((res) => res.json())
      .then((data) => {
        setAdminSetupRequired(Boolean(data?.setupRequired));
      })
      .catch(() => {});
  }, [adminPanelOpen, adminLoggedIn]);

  // Fetch admin records from server (Bearer token protected)
  const fetchAdminRecords = (tokenOverride?: string) => {
    const token = tokenOverride || adminToken;
    if (!token) return;
    setIsLoadingAdminRecords(true);
    fetch(`${API_BASE}/pi?action=admin-records`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then(res => {
        if (res.status === 401) {
          setAdminLoggedIn(false);
          setAdminToken(null);
          throw new Error("Unauthorized access");
        }
        if (!res.ok) throw new Error("Failed loading records");
        return res.json();
      })
      .then(data => {
        setAdminUsers(data.users || []);
        setAdminLogs(data.auditLogs || []);
        setAdminDownloads(data.downloads || []);
        setIsLoadingAdminRecords(false);
      })
      .catch(() => {
        setAdminUsers([]);
        setAdminLogs([]);
        setIsLoadingAdminRecords(false);
      });
  };

  const fetchA2UStatus = async (tokenOverride?: string) => {
    const token = tokenOverride || adminToken;
    if (!token) return;
    setIsLoadingA2uStatus(true);
    try {
      const res = await fetch(`${API_BASE}/pi?action=a2u-status`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        setAdminLoggedIn(false);
        setAdminToken(null);
        return;
      }
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        setA2uStatus(data);
      }
    } catch {
    } finally {
      setIsLoadingA2uStatus(false);
    }
  };

  useEffect(() => {
    if (adminLoggedIn && adminToken) {
      fetchAdminRecords(adminToken);
      fetchA2UStatus(adminToken);
    }
  }, [adminLoggedIn, adminToken]);

  // Inactivity Admin Session Lockout (3 Minutes)
  useEffect(() => {
    if (adminLoggedIn) {
      setInactivityTimer(180);
      if (timerRef.current) clearInterval(timerRef.current);
      
      timerRef.current = setInterval(() => {
        setInactivityTimer(prev => {
          if (prev <= 1) {
            setAdminLoggedIn(false);
            setAdminToken(null);
            setAdminError("Administrative session auto-locked due to 3 minutes of inactivity.");
            if (timerRef.current) clearInterval(timerRef.current);
            return 180;
          }
          return prev - 1;
        });
      }, 1000);
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [adminLoggedIn]);

  const resetInactivityTimer = () => {
    if (adminLoggedIn) {
      setInactivityTimer(180);
    }
  };

  // Server-side Admin Password verification (or first-run scrypt claim)
  const handleAdminLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingAdminAuth) return;
    setAdminError('');

    if (adminSetupRequired) {
      if (adminPassword.trim().length < 6) {
        setAdminError("Choose an admin password with at least 6 characters.");
        return;
      }
      if (adminPassword !== adminPasswordConfirm) {
        setAdminError("Passwords do not match.");
        return;
      }
    }

    setIsSubmittingAdminAuth(true);
    try {
      const action = adminSetupRequired ? 'admin-claim-password' : 'admin-verify-pin';
      const res = await fetch(`${API_BASE}/pi?action=${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, password: adminPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success || !data?.adminToken) {
        if (data?.setupRequired) setAdminSetupRequired(true);
        setAdminError(data?.error || "Access Denied. Incorrect Administrative Password.");
        return;
      }
      setAdminToken(data.adminToken);
      setAdminLoggedIn(true);
      setAdminSetupRequired(false);
      setAdminError('');
      setAdminPassword('');
      setAdminPasswordConfirm('');
      fetchAdminRecords(data.adminToken);
      fetchA2UStatus(data.adminToken);
    } catch {
      setAdminError("Unable to reach admin verification server. Check network and retry.");
    } finally {
      setIsSubmittingAdminAuth(false);
    }
  };

  const handleAdminLogout = () => {
    setAdminLoggedIn(false);
    setAdminToken(null);
    setAdminPassword('');
    setAdminPasswordConfirm('');
    setA2uStatus(null);
    setA2uResult(null);
    setA2uBatchPassword('');
    setA2uBatchReport(null);
  };

  // Send Pi Testnet App-to-User (A2U) payout with synchronous double-tap guard
  const handleSendA2UPayout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (a2uSendLockRef.current || isSendingA2u) return;

    if (!adminToken) {
      setAdminLoggedIn(false);
      setAdminError("Admin session expired. Unlock Admin Console again.");
      return;
    }

    const rawRecipientInput = a2uRecipientUid.trim();
    if (!rawRecipientInput || rawRecipientInput.length < 3) {
      setA2uResult({
        success: false,
        status: 'VALIDATION_ERROR',
        error: 'Enter a signed-in Pi user UID first.',
      });
      return;
    }

    let cleanUid = rawRecipientInput;
    let resolvedExpectedWallet: string | undefined;
    const upperCandidate = rawRecipientInput.replace(/[\r\n\s]+/g, '').toUpperCase();
    if (/^G[A-Z2-7]{55}$/.test(upperCandidate)) {
      if (upperCandidate === 'GALI2IMR53SA7J2JSSKLQJOECOLEWNSRKQQ3XZCY75RZL6INFZBJSPWS') {
        setA2uResult({
          success: false,
          status: 'EXCLUDED_WALLET',
          error: 'Excluded Mainnet review wallet cannot be used. Enter a Testnet Pioneer UID instead.',
        });
        return;
      }
      const mappedMatch = a2uStatus?.checklistWallets?.find(
        (w) => w.walletAddress === upperCandidate && Boolean(w.mappedUid)
      );
      if (!mappedMatch?.mappedUid) {
        setA2uResult({
          success: false,
          status: 'WALLET_ADDRESS_NOT_UID',
          error: `Pi Platform requires a Pioneer UID, not a G... wallet address (${upperCandidate.slice(0, 6)}...${upperCandidate.slice(-5)}). Paste the Pioneer's UID or link this wallet in the 5-Wallet Checklist below first.`,
        });
        return;
      }
      cleanUid = mappedMatch.mappedUid;
      resolvedExpectedWallet = upperCandidate;
    }

    const parsedAmount = Number(a2uAmount);
    if (!Number.isFinite(parsedAmount) || parsedAmount < 0.01 || parsedAmount > 10) {
      setA2uResult({
        success: false,
        status: 'VALIDATION_ERROR',
        recipientUid: cleanUid,
        error: 'Amount must be between 0.01 and 10 Test-Pi.',
      });
      return;
    }

    const cleanMemo = (a2uMemo.trim() || 'SIRWISE A2U test reward').slice(0, 28);
    const idempotencyKey =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `a2u-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

    a2uSendLockRef.current = true;
    setIsSendingA2u(true);
    setA2uResult(null);

    try {
      const res = await fetch(`${API_BASE}/pi?action=a2u-send`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          action: 'a2u-send',
          uid: cleanUid,
          ...(resolvedExpectedWallet ? { expectedToAddress: resolvedExpectedWallet } : {}),
          amount: parsedAmount,
          memo: cleanMemo,
          idempotencyKey,
          initiatedBy: piAuthUser?.username ? `@${piAuthUser.username}` : 'ADMINISTRATOR',
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        setAdminLoggedIn(false);
        setAdminToken(null);
        setAdminError("Admin session expired. Unlock Admin Console again.");
        return;
      }

      setA2uResult({
        success: Boolean(res.ok && data?.success),
        status: String(data?.status || (res.ok ? 'COMPLETED' : 'FAILED')),
        paymentId: data?.paymentId,
        txid: data?.txid,
        recipientUid: data?.recipientUid || cleanUid,
        toAddress: data?.toAddress,
        amount: data?.amount ?? parsedAmount,
        memo: data?.memo ?? cleanMemo,
        error: data?.error,
        idempotent: Boolean(data?.idempotent),
      });

      await fetchA2UStatus(adminToken);
      fetchAdminRecords(adminToken);
    } catch (err: any) {
      setA2uResult({
        success: false,
        status: 'NETWORK_ERROR',
        recipientUid: cleanUid,
        amount: parsedAmount,
        memo: cleanMemo,
        error: err?.message || 'Network error calling A2U endpoint.',
      });
    } finally {
      a2uSendLockRef.current = false;
      setIsSendingA2u(false);
    }
  };

  // Link a Pioneer UID to one of the 5 Testnet checklist wallet addresses on server
  const handleSaveWalletMapping = async (rowIdx: number) => {
    if (linkingRowIdx !== null) return;
    const row = a2uBatchRows[rowIdx];
    if (!row) return;

    const walletAddress = row.walletAddress.replace(/[\r\n\s]+/g, '').trim().toUpperCase();
    const uid = row.uid.trim();
    const bearerCredential = a2uBatchPassword.trim() || adminToken || '';

    if (!bearerCredential) {
      setA2uMappingNotice({
        type: 'error',
        rowIdx,
        message: 'Unlock Admin Console or enter ADMIN_PASSWORD to save wallet mappings.',
      });
      return;
    }

    if (walletAddress === 'GALI2IMR53SA7J2JSSKLQJOECOLEWNSRKQQ3XZCY75RZL6INFZBJSPWS') {
      setA2uMappingNotice({
        type: 'error',
        rowIdx,
        message: 'Excluded Mainnet review wallet cannot be mapped for Testnet A2U.',
      });
      return;
    }

    if (!/^G[A-Z2-7]{55}$/.test(walletAddress)) {
      setA2uMappingNotice({
        type: 'error',
        rowIdx,
        message: `Row #${rowIdx + 1} walletAddress must be a valid 56-char G... Testnet address.`,
      });
      return;
    }

    if (!uid || uid.length < 3 || uid.length > 128 || /\s/.test(uid)) {
      setA2uMappingNotice({
        type: 'error',
        rowIdx,
        message: `Enter a valid Pioneer UID for Wallet #${rowIdx + 1} before saving.`,
      });
      return;
    }

    if (/^G[A-Z2-7]{55}$/.test(uid.toUpperCase())) {
      setA2uMappingNotice({
        type: 'error',
        rowIdx,
        message: `Enter a Pioneer UID (not a G... wallet address) in the Link UID box for Row #${rowIdx + 1}.`,
      });
      return;
    }

    setLinkingRowIdx(rowIdx);
    setA2uMappingNotice(null);

    try {
      const res = await fetch(`${API_BASE}/pi?action=a2u-link-wallet`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${bearerCredential}`,
        },
        body: JSON.stringify({
          action: 'a2u-link-wallet',
          walletAddress,
          uid,
          ...(rowIdx === 0 && piAuthUser?.uid === uid && piAuthUser?.username
            ? { username: piAuthUser.username }
            : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setA2uMappingNotice({
          type: 'error',
          rowIdx,
          message: data?.error || `Failed to save mapping (HTTP ${res.status}).`,
        });
        return;
      }

      if (adminToken) {
        await fetchA2UStatus(adminToken);
      }
      setA2uMappingNotice({
        type: 'success',
        rowIdx,
        message: `Saved mapping for Wallet #${rowIdx + 1} (${walletAddress.slice(0, 6)}...${walletAddress.slice(-5)}) -> UID ${uid}. Ready for batch.`,
      });
    } catch (err: any) {
      setA2uMappingNotice({
        type: 'error',
        rowIdx,
        message: err?.message || 'Network error while saving wallet mapping.',
      });
    } finally {
      setLinkingRowIdx(null);
    }
  };

  // Fetch read-only A2U readiness report (/api/pi?action=a2u-readiness)
  const fetchA2UReadiness = async (tokenOverride?: string) => {
    const bearerCredential = tokenOverride || a2uBatchPassword.trim() || adminToken || '';
    if (!bearerCredential) {
      setA2uMappingNotice({
        type: 'error',
        message: 'Unlock Admin Console or enter ADMIN_PASSWORD to check readiness.',
      });
      return;
    }
    setIsCheckingReadiness(true);
    try {
      const walletsQuery = a2uBatchRows
        .map((r) => r.walletAddress.replace(/[\r\n\s]+/g, '').trim().toUpperCase())
        .filter((w) => /^G[A-Z2-7]{55}$/.test(w))
        .join(',');
      const url = `${API_BASE}/pi?action=a2u-readiness${walletsQuery ? `&wallets=${encodeURIComponent(walletsQuery)}` : ''}`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${bearerCredential}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setA2uMappingNotice({
          type: 'error',
          message: data?.error || `Readiness check failed (HTTP ${res.status}).`,
        });
        return;
      }
      setA2uReadiness({
        mappedCount: Number(data.mappedCount ?? 0),
        unmappedCount: Number(data.unmappedCount ?? 0),
        checklistCount: Number(data.checklistCount ?? a2uBatchRows.length),
        uniqueCompletedA2UCount: Number(data.uniqueCompletedA2UCount ?? 0),
        targetUniqueA2UCount: Number(data.targetUniqueA2UCount ?? 5),
        progressLabel: String(data.progressLabel || `${data.uniqueCompletedA2UCount ?? 0} / 5`),
        wallets: Array.isArray(data.wallets) ? data.wallets : [],
      });
      if (adminToken) {
        void fetchA2UStatus(adminToken);
      }
    } catch (err: any) {
      setA2uMappingNotice({
        type: 'error',
        message: err?.message || 'Unable to check A2U readiness.',
      });
    } finally {
      setIsCheckingReadiness(false);
    }
  };

  // Run Sequential A2U Test (up to 5 unique Testnet wallets, one at a time via /api/pi?action=a2u-batch)
  const executeSequentialA2UBatch = async (onlyMappedMode: boolean) => {
    if (a2uBatchLockRef.current || isRunningA2uBatch) return;

    const bearerCredential = a2uBatchPassword.trim() || adminToken || '';
    if (!bearerCredential) {
      setA2uBatchReport({
        success: false,
        error: 'Enter ADMIN_PASSWORD or unlock the Admin Console first.',
      });
      return;
    }

    const nonEmpty = a2uBatchRows
      .map((row) => ({
        walletAddress: row.walletAddress.replace(/[\r\n\s]+/g, '').trim().toUpperCase(),
        uid: row.uid.trim(),
        amount: Number(row.amount || 0.1),
        memo: (row.memo.trim() || 'SIRWISE A2U test reward').slice(0, 28),
      }))
      .filter((row) => row.walletAddress.length > 0 || row.uid.length > 0);

    if (nonEmpty.length === 0) {
      setA2uBatchReport({
        success: false,
        error: 'Enter at least 1 Testnet wallet address (or Pioneer UID) before running the sequential A2U test.',
      });
      return;
    }

    const EXCLUDED_MAINNET = 'GALI2IMR53SA7J2JSSKLQJOECOLEWNSRKQQ3XZCY75RZL6INFZBJSPWS';
    const seenWallets = new Set<string>();
    const seenUids = new Set<string>();
    for (const item of nonEmpty) {
      if (item.walletAddress === EXCLUDED_MAINNET) {
        setA2uBatchReport({
          success: false,
          error: `Excluded Mainnet review wallet (${EXCLUDED_MAINNET}) cannot be used in Testnet A2U payouts.`,
        });
        return;
      }
      if (item.walletAddress) {
        if (!/^G[A-Z2-7]{55}$/.test(item.walletAddress)) {
          setA2uBatchReport({
            success: false,
            error: `Invalid Pi walletAddress (${item.walletAddress}). Expected 56-char G... public key.`,
          });
          return;
        }
        if (seenWallets.has(item.walletAddress)) {
          setA2uBatchReport({
            success: false,
            error: `Duplicate walletAddress detected (${item.walletAddress}). All wallets must be unique.`,
          });
          return;
        }
        seenWallets.add(item.walletAddress);
      }
      if (item.uid) {
        if (/^G[A-Z2-7]{55}$/.test(item.uid.toUpperCase())) {
          setA2uBatchReport({
            success: false,
            error: `Invalid UID for ${item.walletAddress}: Link UID expects a Pioneer UID, not a G... wallet address.`,
          });
          return;
        }
        if (seenUids.has(item.uid)) {
          setA2uBatchReport({
            success: false,
            error: `Duplicate UID detected (${item.uid}). All recipients must be unique.`,
          });
          return;
        }
        seenUids.add(item.uid);
      }
      if (!Number.isFinite(item.amount) || item.amount <= 0 || item.amount > 10) {
        setA2uBatchReport({
          success: false,
          error: `Amount for ${item.walletAddress || item.uid} must be > 0 and <= 10 Test-Pi.`,
        });
        return;
      }
    }

    a2uBatchLockRef.current = true;
    setIsRunningA2uBatch(true);
    setA2uBatchReport(null);

    try {
      const res = await fetch(`${API_BASE}/pi?action=a2u-batch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${bearerCredential}`,
        },
        body: JSON.stringify({
          action: 'a2u-batch',
          onlyMapped: onlyMappedMode,
          recipients: nonEmpty.map((item) => ({
            ...(item.walletAddress ? { walletAddress: item.walletAddress } : {}),
            ...(item.uid ? { uid: item.uid } : {}),
            amount: item.amount,
            memo: item.memo,
          })),
          initiatedBy: piAuthUser?.username ? `@${piAuthUser.username}` : 'ADMINISTRATOR',
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        setA2uBatchReport({
          success: false,
          error: data?.error || 'Unauthorized. Verify your ADMIN_PASSWORD.',
        });
        return;
      }

      if (!res.ok) {
        setA2uBatchReport({
          success: false,
          error: data?.error || `HTTP ${res.status}`,
        });
        return;
      }

      setA2uBatchReport({
        success: Boolean(data?.success),
        completedCount: Number(data?.completedCount ?? 0),
        skippedCount: Number(data?.skippedCount ?? 0),
        failedCount: Number(data?.failedCount ?? 0),
        totalCount: Number(data?.totalCount ?? nonEmpty.length),
        cleanedIncompletePayments: Array.isArray(data?.cleanedIncompletePayments)
          ? data.cleanedIncompletePayments
          : [],
        results: Array.isArray(data?.results) ? data.results : [],
      });
      setA2uBatchPassword('');
      if (adminToken) {
        await fetchA2UStatus(adminToken);
        await fetchA2UReadiness(adminToken);
        fetchAdminRecords(adminToken);
      }
    } catch (err: any) {
      setA2uBatchReport({
        success: false,
        error: err?.message || 'Network error while running sequential A2U batch.',
      });
    } finally {
      a2uBatchLockRef.current = false;
      setIsRunningA2uBatch(false);
    }
  };

  const handleRunSequentialA2UBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    await executeSequentialA2UBatch(false);
  };

  // Handle Chat Submit with AI Professor
  const handleChatSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatPrompt.trim()) return;

    const query = chatPrompt;
    setChatPrompt('');
    setChatHistory(prev => [...prev, { role: 'user', text: query }]);
    setIsChatLoading(true);

    try {
      const response = await fetch(`${API_BASE}/pi?action=chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'chat',
          prompt: query,
          history: chatHistory
        })
      });

      const data = await response.json();
      setChatHistory(prev => [...prev, { role: 'model', text: data.text || 'Greetings! As your AI Professor, I recommend reviewing our executive syllabus and digital acceleration framework.' }]);
    } catch (err) {
      setChatHistory(prev => [...prev, { role: 'model', text: `As your SIRWISE AI Professor, here is my guidance regarding "${query}":\n\n• **Executive Foundation**: Digital acceleration requires institutional structuring and automated audit systems.\n• **Asset Alignment**: Access the corresponding module in the SIRWISE Hub to implement this framework.\n• **Certification Path**: Complete all modules to unlock your executive credential.` }]);
    } finally {
      setIsChatLoading(false);
    }
  };

  // Launch Checkout Modal
  const handleBuyClick = (product: DigitalProduct) => {
    clearAllPaymentState();
    noticeShownRef.current = false;
    setSelectedProduct(product);
    setCheckoutModalOpen(true);
    setCheckoutStatus(null);
    setDeveloperNotice('');
    setPiNotice('');
    setBillingName(currentUser.name && !/\budo\b/i.test(currentUser.name) ? currentUser.name : '');
    setBillingEmail(currentUser.email || '');
    setBillingPhone(currentUser.phone && /^\+\d/.test(currentUser.phone) ? currentUser.phone : '');
    setBillingCountry(currentUser.country || 'Nigeria');
    setSelectedGateway('pi_testnet');
  };

  const handleDismissCheckoutError = () => {
    clearAllPaymentState();
    noticeShownRef.current = false;
    setPiNotice('');
  };

  const handleCloseCheckoutModal = () => {
    clearAllPaymentState();
    noticeShownRef.current = false;
    setPiNotice('');
    setCheckoutStatus(null);
    setCheckoutModalOpen(false);
    setSelectedProduct(null);
  };

  // Perform Pi Testnet Payment
  const executePayment = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProduct) return;
    handlePiTestnetPayment();
  };

  // Filter products by active category
  const filteredProducts = programmesList.filter(p => {
    if (marketCategory === 'all') return true;
    return p.category === marketCategory;
  });

  return (
    <div 
      className="bg-[#0B132B] min-h-screen flex flex-col font-sans text-slate-200 selection:bg-[#FFD700] selection:text-[#0B132B]"
      onMouseMove={resetInactivityTimer}
      onClick={resetInactivityTimer}
      onKeyDown={resetInactivityTimer}
    >
      
      {/* SINGLE CORPORATE EXECUTIVE HEADER — Real SIRWISE Logo + Knowledge Hub, Downloads, AI Professor, Compliance Protocol + Pi Status */}
      <header className="bg-[#0B132B]/95 backdrop-blur-md border-b border-[#FFD700]/20 py-3.5 px-4 sm:px-8 sticky top-0 z-50 shadow-xl">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-3">
          
          {/* Logo (7 fast taps within 2s opens Admin Desk at /admin) */}
          <div
            role="button"
            tabIndex={0}
            data-logo-taps={logoTaps}
            onClick={handleLogoTap}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                handleLogoTap(e as unknown as React.MouseEvent<HTMLElement>);
              }
            }}
            className="cursor-pointer select-none transition-transform duration-200 active:scale-95 flex items-center gap-3 shrink-0"
            title="SIRWISE Global Digital Hub"
          >
            <SirwiseLogo className="h-10 sm:h-12 w-auto" showText={true} />
            <div className="hidden lg:block border-l border-[#FFD700]/20 pl-3 text-left">
              <div className="text-[10px] font-black text-[#FFD700] tracking-widest uppercase font-montserrat">
                SIRWISE GLOBAL DIGITAL HUB
              </div>
              <div className="text-[10px] text-slate-400 font-sans">
                Knowledge Hub • Charter RC BN3583778
              </div>
            </div>
          </div>

          {/* Navigation Bar: Knowledge Hub, Downloads, AI Professor, Compliance Protocol */}
          <nav className="flex items-center gap-1.5 sm:gap-2 overflow-x-auto max-w-full py-0.5">
            <button
              onClick={() => navigateTo('/knowledge-hub')}
              className={`flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-montserrat font-bold uppercase tracking-wider transition duration-200 ${
                currentTab === 'marketplace' && !adminPanelOpen
                  ? 'bg-[#FFD700] text-[#0B132B] shadow-md shadow-[#FFD700]/20 font-black'
                  : 'text-slate-300 hover:text-white hover:bg-zinc-900/80'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>Knowledge Hub</span>
            </button>

            <button
              onClick={() => navigateTo('/downloads')}
              className={`flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-montserrat font-bold uppercase tracking-wider transition duration-200 relative ${
                currentTab === 'downloads' && !adminPanelOpen
                  ? 'bg-[#FFD700] text-[#0B132B] shadow-md shadow-[#FFD700]/20 font-black'
                  : 'text-slate-300 hover:text-white hover:bg-zinc-900/80'
              }`}
            >
              <Download className="w-3.5 h-3.5" />
              <span>Downloads</span>
              {verifiedUnlockedIds.length > 0 && (
                <span className="w-4 h-4 bg-emerald-500 text-black font-mono font-black text-[9px] rounded-full flex items-center justify-center">
                  {verifiedUnlockedIds.length}
                </span>
              )}
            </button>
            <button
              onClick={() => navigateTo('/ai-professor')}
              className={`flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-montserrat font-bold uppercase tracking-wider transition duration-200 ${
                currentTab === 'professor' && !adminPanelOpen
                  ? 'bg-[#FFD700] text-[#0B132B] shadow-md shadow-[#FFD700]/20 font-black'
                  : 'text-slate-300 hover:text-white hover:bg-zinc-900/80'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5 text-[#FFD700]" />
              <span>AI Professor</span>
            </button>

            <button
              onClick={() => navigateTo('/compliance')}
              className={`flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-montserrat font-bold uppercase tracking-wider transition duration-200 ${
                (currentTab === 'compliance' || currentTab === 'privacy' || currentTab === 'terms') && !adminPanelOpen
                  ? 'bg-[#FFD700] text-[#0B132B] shadow-md shadow-[#FFD700]/20 font-black'
                  : 'text-slate-300 hover:text-white hover:bg-zinc-900/80'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5 text-[#FFD700]" />
              <span>Compliance Protocol</span>
            </button>

            {isPiBrowser && (
              <span className="px-2.5 py-1.5 rounded-xl bg-zinc-900 border border-zinc-700 text-[#FFD700] font-bold text-[10px] uppercase shrink-0">
                Pi Browser Detected
              </span>
            )}

            {piAuthUser ? (
              <span className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-montserrat font-bold uppercase tracking-wider border border-emerald-500/40 bg-emerald-500/10 text-emerald-400 shrink-0">
                {IS_PI_SANDBOX ? 'Pi Verified Testnet' : 'Pi Verified'}
              </span>
            ) : (
              <button
                onClick={handlePiAuth}
                disabled={isPiAuthenticating}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-montserrat font-bold uppercase tracking-wider transition duration-200 border border-[#FFD700]/40 bg-[#FFD700]/10 text-[#FFD700] hover:bg-[#FFD700] hover:text-[#0B132B] shrink-0"
              >
                <span>{isPiAuthenticating ? 'Signing in...' : 'Sign in with Pi'}</span>
              </button>
            )}
          </nav>

        </div>
      </header>

      {/* PWA INSTALL BANNER */}
      {isInstallable && !isInstalled && (
        <div className="bg-gradient-to-r from-zinc-950 via-[#0B132B] to-zinc-950 border-b border-zinc-800 py-2 px-4 text-xs">
          <div className="max-w-7xl mx-auto flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Smartphone className="w-4 h-4 text-[#FFD700]" />
              <span className="text-slate-300">Install SIRWISE standalone app for instant offline downloads</span>
            </div>
            <button 
              onClick={install}
              className="px-3 py-1 bg-[#FFD700] text-[#0B132B] font-bold text-[11px] rounded-lg"
            >
              Install
            </button>
          </div>
        </div>
      )}

      {/* VOLUNTEER PIONEER SIGN-IN CONFIRMATION BANNER (for Testnet A2U Verification Screenshots) */}
      {piAuthUser && (
        <div className="bg-emerald-950/35 border-b border-emerald-500/30 py-2.5 px-4 text-xs">
          <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2.5 font-mono">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="px-2 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 font-bold text-[10px] uppercase">
                {piAuthUser.walletAddress ? 'Pi Sign-In Mapped' : 'Pi Sign-In Verified'}
              </span>
              <span className="text-white font-bold">
                @{piAuthUser.username}
              </span>
              <span className="text-slate-400">
                UID:{' '}
                <strong className="text-emerald-300">
                  {piAuthUser.uid
                    ? piAuthUser.uid.length > 16
                      ? `${piAuthUser.uid.slice(0, 8)}...${piAuthUser.uid.slice(-6)}`
                      : piAuthUser.uid
                    : 'Active'}
                </strong>
              </span>
              <span className="text-slate-400">
                Wallet:{' '}
                <strong className="text-[#FFD700] break-all">
                  {piAuthUser.walletAddress || 'Linked via Pi Browser session'}
                </strong>
              </span>
            </div>
            <span className="text-[10px] text-slate-400 uppercase">
              {IS_PI_SANDBOX ? 'Pi Testnet Session Confirmed' : 'Pi Mainnet Session Confirmed'}
            </span>
          </div>
        </div>
      )}

      {/* MAIN CONTAINER */}
      <main className="flex-grow w-full max-w-7xl mx-auto px-4 py-8">

        {/* 1. ADMINISTRATIVE DASHBOARD (Server-Verified ADMIN_PASSWORD) */}
        {adminPanelOpen ? (
          <div className="bg-zinc-950 border border-[#FFD700]/30 rounded-2xl p-6 shadow-2xl relative">
            
            <div className="flex flex-col md:flex-row items-start md:items-center justify-between border-b border-zinc-850 pb-4 mb-6 gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <Shield className="w-6 h-6 text-[#FFD700]" />
                  <h2 className="text-xl font-black font-cinzel text-white uppercase tracking-tight">
                    SIRWISE COMPLIANCE & ADMIN DESK
                  </h2>
                </div>
                <p className="text-xs text-slate-400 mt-1 font-mono">
                  Administrative Node Verification • License RC BN3583778 • Auto-lock 180s
                </p>
              </div>

              <div className="flex items-center gap-3">
                {adminLoggedIn && (
                  <div className="flex items-center gap-2 bg-black border border-zinc-800 px-3 py-1.5 rounded-xl font-mono text-xs">
                    <Clock className="w-3.5 h-3.5 text-red-400 animate-pulse" />
                    <span className="text-red-400 font-bold">LOCK: {inactivityTimer}s</span>
                    <button 
                      onClick={handleAdminLogout}
                      className="ml-2 px-2 py-0.5 bg-red-600 hover:bg-red-700 text-white font-bold text-[10px] rounded transition"
                    >
                      Logout
                    </button>
                  </div>
                )}
                <button
                  onClick={() => {
                    if (window.location.pathname.toLowerCase().startsWith('/admin')) {
                      navigateTo('/');
                    } else {
                      setAdminPanelOpen(false);
                    }
                  }}
                  aria-label="Close Administrative Console"
                  className="p-1.5 rounded-lg border border-zinc-800 text-slate-400 hover:text-white"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {!adminLoggedIn ? (
              /* Server-Verified Admin Password Login (or First-Run Claim) */
              <div className="max-w-md mx-auto py-12 text-center font-mono">
                <div className="w-14 h-14 bg-yellow-500/10 border border-[#FFD700]/30 rounded-full flex items-center justify-center mx-auto mb-4 text-[#FFD700]">
                  <Lock className="w-6 h-6" />
                </div>
                <h3 className="text-lg font-bold text-white mb-1">
                  {adminSetupRequired ? 'First-Run Admin Password Setup' : 'Administrative Gateway Locked'}
                </h3>
                <p className="text-xs text-slate-400 mb-6">
                  {adminSetupRequired
                    ? 'Set an admin password to protect Admin A2U Testnet payouts and compliance logs (overridden automatically when ADMIN_PASSWORD env is set).'
                    : 'Enter your server-configured ADMIN_PASSWORD to unlock App-to-User payouts and audit records.'}
                </p>

                <form onSubmit={handleAdminLoginSubmit} className="space-y-4">
                  <input 
                    type="password"
                    value={adminPassword}
                    onChange={(e) => setAdminPassword(e.target.value)}
                    aria-label="Enter Admin Password"
                    placeholder={adminSetupRequired ? 'Create admin password (min 6 chars)' : 'Enter admin password'}
                    className="w-full text-center px-4 py-3 bg-black border border-zinc-800 rounded-xl focus:border-[#FFD700] outline-none text-white text-sm"
                    required
                  />
                  {adminSetupRequired && (
                    <input 
                      type="password"
                      value={adminPasswordConfirm}
                      onChange={(e) => setAdminPasswordConfirm(e.target.value)}
                      aria-label="Confirm Admin Password"
                      placeholder="Confirm admin password"
                      className="w-full text-center px-4 py-3 bg-black border border-zinc-800 rounded-xl focus:border-[#FFD700] outline-none text-white text-sm"
                      required
                    />
                  )}
                  {adminError && (
                    <p className="text-xs text-red-400 font-mono bg-red-500/10 py-2 px-3 rounded-lg">
                      {adminError}
                    </p>
                  )}
                  <button 
                    type="submit"
                    disabled={isSubmittingAdminAuth}
                    className="w-full py-3 bg-[#FFD700] hover:bg-yellow-400 disabled:opacity-60 text-black font-black text-xs uppercase rounded-xl transition"
                  >
                    {isSubmittingAdminAuth
                      ? 'Verifying...'
                      : adminSetupRequired
                        ? 'Save Password & Unlock Console'
                        : 'Unlock Administrative Console'}
                  </button>
                </form>
              </div>
            ) : (
              /* Logged In Admin Workspace */
              <div className="space-y-6 font-mono text-xs">
                
                {/* Admin Navigation Tabs */}
                <div className="flex flex-wrap gap-2 border-b border-zinc-850 pb-3">
                  {[
                    { id: 'a2u', label: `A2U Rewards (${a2uStatus?.uniqueCount ?? 0}/5)` },
                    { id: 'transactions', label: 'Transactions' },
                    { id: 'users', label: 'Users' },
                    { id: 'products', label: 'Products' },
                    { id: 'fraud', label: 'Fraud Alerts' },
                    { id: 'logs', label: 'Audit Trail' }
                  ].map(tab => (
                    <button
                      key={tab.id}
                      onClick={() => setAdminActiveTab(tab.id as any)}
                      className={`px-3 py-1.5 rounded-lg font-bold uppercase transition ${
                        adminActiveTab === tab.id
                          ? 'bg-[#FFD700] text-black font-black'
                          : 'bg-zinc-900 text-slate-400 hover:text-white'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {/* KPI Metrics */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                  <div className="bg-black p-4 rounded-xl border border-zinc-850">
                    <span className="text-[10px] text-slate-500 uppercase block">Mainnet A2U Requirement</span>
                    <span className={`text-xl font-bold ${(a2uStatus?.uniqueCount ?? 0) >= 5 ? 'text-emerald-400' : 'text-[#FFD700]'}`}>
                      {a2uStatus?.uniqueCount ?? 0} / 5 Wallets
                    </span>
                  </div>
                  <div className="bg-black p-4 rounded-xl border border-zinc-850">
                    <span className="text-[10px] text-slate-500 uppercase block">Active Unlocked</span>
                    <span className="text-xl font-bold text-emerald-400">
                      {verifiedUnlockedIds.length} Packages
                    </span>
                  </div>
                  <div className="bg-black p-4 rounded-xl border border-zinc-850">
                    <span className="text-[10px] text-slate-500 uppercase block">
                      {IS_PI_SANDBOX ? 'Pi Testnet Sandbox' : 'Pi Mainnet Mode'}
                    </span>
                    <span className="text-xl font-bold text-purple-400">
                      {IS_PI_SANDBOX ? 'Testnet Only' : 'Mainnet Live'}
                    </span>
                  </div>
                  <div className="bg-black p-4 rounded-xl border border-zinc-850">
                    <span className="text-[10px] text-slate-500 uppercase block">Compliance Charter</span>
                    <span className="text-xl font-bold text-[#FFD700]">RC BN3583778</span>
                  </div>
                </div>

                {/* Tab: App-to-User (A2U) Testnet Rewards Panel */}
                {adminActiveTab === 'a2u' && (() => {
                  const activeHost = typeof window !== 'undefined' ? window.location.host : 'sirwise';
                  const trimmedSingleInput = a2uRecipientUid.trim().replace(/[\r\n\s]+/g, '').toUpperCase();
                  const singleIsGAddress = /^G[A-Z2-7]{55}$/.test(trimmedSingleInput);
                  const singleMappedMatch = singleIsGAddress
                    ? a2uStatus?.checklistWallets?.find((w) => w.walletAddress === trimmedSingleInput && Boolean(w.mappedUid))
                    : undefined;
                  const mappedChecklistCount = a2uBatchRows.filter((row) => {
                    const addr = row.walletAddress.replace(/[\r\n\s]+/g, '').trim().toUpperCase();
                    return Boolean(
                      a2uStatus?.checklistWallets?.find((w) => w.walletAddress === addr && Boolean(w.mappedUid))
                    );
                  }).length;

                  return (
                  <div className="space-y-5">
                    {/* Host & PI_SANDBOX Environment Clarity Banner */}
                    <div className="bg-black px-4 py-2.5 rounded-xl border border-zinc-800 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-slate-400 uppercase text-[10px]">Deployment Host:</span>
                        <span className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-white font-mono">
                          {activeHost}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`px-2.5 py-0.5 rounded font-bold uppercase text-[10px] border ${
                            IS_PI_SANDBOX && (a2uStatus ? a2uStatus.testnetOnly : true)
                              ? 'bg-purple-500/15 border-purple-500/40 text-purple-300'
                              : 'bg-red-500/15 border-red-500/40 text-red-300'
                          }`}
                        >
                          PI_SANDBOX={IS_PI_SANDBOX ? 'true' : 'false'} ({IS_PI_SANDBOX ? 'Paired Testnet' : 'Mainnet — A2U Locked'})
                        </span>
                        <span
                          className={`px-2.5 py-0.5 rounded font-bold uppercase text-[10px] border ${
                            mappedChecklistCount >= a2uBatchRows.length
                              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                              : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                          }`}
                        >
                          {mappedChecklistCount} / {a2uBatchRows.length} Wallets MAPPED
                        </span>
                      </div>
                    </div>

                    {/* Signed-In Pioneer Identity + A2U Server Readiness */}
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      <div className="bg-black p-4 rounded-xl border border-zinc-800 space-y-2.5">
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] text-[#FFD700] uppercase font-bold">
                            Signed-In Pi User (Pi Browser Session)
                          </span>
                          <button
                            type="button"
                            onClick={() => authenticateWithPi(true, ['username'])}
                            disabled={isPiAuthenticating}
                            className="px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[10px] text-slate-200 font-bold uppercase"
                          >
                            {isPiAuthenticating ? 'Refreshing...' : 'Refresh Pi Sign-In'}
                          </button>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                          <div className="p-2.5 rounded-lg bg-zinc-950 border border-zinc-900">
                            <span className="text-[9px] text-slate-500 uppercase block">Pi Username</span>
                            <span className="text-white font-bold break-all">
                              {piAuthUser?.username ? `@${piAuthUser.username}` : 'Not signed in'}
                            </span>
                          </div>
                          <div className="p-2.5 rounded-lg bg-zinc-950 border border-zinc-900">
                            <span className="text-[9px] text-slate-500 uppercase block">Pi App UID</span>
                            <span className="text-emerald-400 font-bold break-all">
                              {piAuthUser?.uid || 'Open in Pi Browser to load UID'}
                            </span>
                          </div>
                        </div>
                        {piAuthUser?.uid && (
                          <div className="flex flex-wrap gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => setA2uRecipientUid(piAuthUser.uid)}
                              className="px-3 py-1.5 rounded-lg bg-[#FFD700]/15 hover:bg-[#FFD700]/25 border border-[#FFD700]/40 text-[#FFD700] text-[10px] font-bold uppercase"
                            >
                              Use Signed-In UID as Recipient
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                try {
                                  navigator.clipboard?.writeText(piAuthUser.uid);
                                  setA2uCopiedUid(true);
                                  setTimeout(() => setA2uCopiedUid(false), 2000);
                                } catch {}
                              }}
                              className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-slate-200 text-[10px] font-bold uppercase"
                            >
                              {a2uCopiedUid ? 'UID Copied' : 'Copy UID'}
                            </button>
                          </div>
                        )}
                      </div>

                      <div className="bg-black p-4 rounded-xl border border-zinc-800 space-y-2.5">
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] text-[#FFD700] uppercase font-bold">
                            Paired Testnet A2U Environment
                          </span>
                          <button
                            type="button"
                            onClick={() => fetchA2UStatus()}
                            disabled={isLoadingA2uStatus}
                            className="text-[10px] text-[#FFD700] hover:underline uppercase font-bold"
                          >
                            {isLoadingA2uStatus ? 'Checking...' : 'Refresh Status'}
                          </button>
                        </div>
                        <div className="grid grid-cols-2 gap-2 text-[11px]">
                          <div className="p-2.5 rounded-lg bg-zinc-950 border border-zinc-900">
                            <span className="text-[9px] text-slate-500 uppercase block">PI_API_KEY</span>
                            <span className={a2uStatus?.apiKeyConfigured ? 'text-emerald-400 font-bold' : 'text-red-400 font-bold'}>
                              {a2uStatus?.apiKeyConfigured ? 'Configured (Server)' : 'Missing on Server'}
                            </span>
                          </div>
                          <div className="p-2.5 rounded-lg bg-zinc-950 border border-zinc-900">
                            <span className="text-[9px] text-slate-500 uppercase block">PI_WALLET_SEED</span>
                            <span className={a2uStatus?.walletSeedConfigured ? 'text-emerald-400 font-bold' : 'text-red-400 font-bold'}>
                              {a2uStatus?.walletSeedConfigured
                                ? `Configured (${a2uStatus.walletPublicKeyMasked || 'Seed'})`
                                : 'Missing on Server'}
                            </span>
                          </div>
                        </div>
                        <div className="text-[10px] text-slate-400">
                          Horizon: <span className="text-slate-200">{a2uStatus?.horizonUrl || 'https://api.testnet.minepi.com'}</span> • Unique Wallets Completed: <strong className="text-white">{a2uStatus?.uniqueCount ?? 0} / 5</strong>
                        </div>
                      </div>
                    </div>

                    {/* Send 0.1 Test-Pi Form */}
                    <form onSubmit={handleSendA2UPayout} className="bg-black p-5 rounded-xl border border-[#FFD700]/30 space-y-4">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-zinc-900 pb-3">
                        <div>
                          <div className="text-white font-bold uppercase text-xs">
                            Send App-to-User (A2U) Test-Pi Reward
                          </div>
                          <div className="text-slate-400 text-[10px] mt-0.5">
                            Requires a Pioneer UID (from Pi.authenticate), not a G... wallet address. Creates Pi Platform A2U payment, submits to Testnet Horizon, and completes with txid.
                          </div>
                        </div>
                        <span className="px-2.5 py-1 rounded bg-purple-500/10 border border-purple-500/30 text-purple-300 text-[10px] font-bold uppercase shrink-0">
                          Test-Pi Only
                        </span>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                        <div className="md:col-span-1">
                          <label className="text-[10px] text-slate-400 block mb-1 uppercase">Recipient Pi UID</label>
                          <input
                            type="text"
                            value={a2uRecipientUid}
                            onChange={(e) => setA2uRecipientUid(e.target.value)}
                            aria-label="Recipient Pi UID"
                            placeholder="Paste Pioneer UID (not G... wallet)"
                            className={`w-full px-3 py-2.5 bg-zinc-950 border rounded-lg text-white text-xs outline-none ${
                              singleIsGAddress && !singleMappedMatch
                                ? 'border-amber-500/80 focus:border-amber-400'
                                : 'border-zinc-800 focus:border-[#FFD700]'
                            }`}
                            required
                          />
                          {singleIsGAddress && (
                            <p
                              className={`mt-1 text-[10px] leading-snug ${
                                singleMappedMatch ? 'text-emerald-400' : 'text-amber-300'
                              }`}
                            >
                              {singleMappedMatch
                                ? `G... wallet detected — will auto-resolve to mapped UID (${singleMappedMatch.mappedUid}).`
                                : 'Pi Platform requires a Pioneer UID, not a 56-char G... wallet address. Enter the Pioneer UID or save a mapping in the checklist below first.'}
                            </p>
                          )}
                        </div>
                        <div>
                          <label className="text-[10px] text-slate-400 block mb-1 uppercase">Amount (Test-Pi)</label>
                          <input
                            type="number"
                            step="0.01"
                            min="0.01"
                            max="10"
                            value={a2uAmount}
                            onChange={(e) => setA2uAmount(e.target.value)}
                            aria-label="A2U Amount Test-Pi"
                            className="w-full px-3 py-2.5 bg-zinc-950 border border-zinc-800 rounded-lg text-white text-xs focus:border-[#FFD700] outline-none"
                            required
                          />
                        </div>
                        <div>
                          <label className="text-[10px] text-slate-400 block mb-1 uppercase">Memo (max 28 chars)</label>
                          <input
                            type="text"
                            maxLength={28}
                            value={a2uMemo}
                            onChange={(e) => setA2uMemo(e.target.value)}
                            aria-label="A2U Memo"
                            className="w-full px-3 py-2.5 bg-zinc-950 border border-zinc-800 rounded-lg text-white text-xs focus:border-[#FFD700] outline-none"
                            required
                          />
                        </div>
                      </div>

                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <span className="text-[10px] text-slate-400">
                          Send to 5 different signed-in Pi UIDs so each Pioneer can claim in Pi Wallet.
                        </span>
                        <button
                          type="submit"
                          disabled={isSendingA2u || (singleIsGAddress && !singleMappedMatch)}
                          className="px-5 py-2.5 bg-[#FFD700] hover:bg-yellow-400 disabled:opacity-60 disabled:cursor-not-allowed text-black font-black text-xs uppercase rounded-xl transition shrink-0 flex items-center justify-center gap-2"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>{isSendingA2u ? 'Submitting A2U Transaction...' : 'Send Test-Pi (A2U)'}</span>
                        </button>
                      </div>

                      {a2uResult && (
                        <div
                          className={`p-4 rounded-xl border text-[11px] space-y-1.5 ${
                            a2uResult.success
                              ? 'bg-emerald-950/30 border-emerald-500/40 text-emerald-200'
                              : 'bg-red-950/40 border-red-500/40 text-red-200'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 font-bold uppercase">
                            <span>Status: {a2uResult.status}</span>
                            {a2uResult.idempotent && <span className="text-[10px]">Duplicate Prevented</span>}
                          </div>
                          {a2uResult.recipientUid && (
                            <div>Recipient UID: <span className="text-white break-all">{a2uResult.recipientUid}</span></div>
                          )}
                          {a2uResult.paymentId && (
                            <div>paymentId: <span className="text-white break-all">{a2uResult.paymentId}</span></div>
                          )}
                          {a2uResult.txid && (
                            <div>txid: <span className="text-white break-all">{a2uResult.txid}</span></div>
                          )}
                          {a2uResult.toAddress && (
                            <div>Wallet Address: <span className="text-white break-all">{a2uResult.toAddress}</span></div>
                          )}
                          {a2uResult.error && (
                            <div className="text-red-300 font-semibold pt-1">Error: {a2uResult.error}</div>
                          )}
                        </div>
                      )}
                    </form>

                    {/* Testnet A2U (4-Wallet Checklist) Sequential Batch Runner */}
                    <form onSubmit={handleRunSequentialA2UBatch} className="bg-black p-5 rounded-xl border border-emerald-500/30 space-y-4">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-zinc-900 pb-3">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-white font-bold uppercase text-xs">
                              Testnet A2U (4-Wallet Checklist)
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase border ${
                                mappedChecklistCount >= a2uBatchRows.length
                                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                                  : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                              }`}
                            >
                              {mappedChecklistCount}/{a2uBatchRows.length} Mapped
                            </span>
                          </div>
                          <div className="text-slate-400 text-[10px] mt-0.5">
                            Preloaded with the 4 current Testnet wallets (excluding Mainnet GALI2...SPWS). Check readiness, run only MAPPED rows safely, or save missing Pioneer UIDs below.
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => fetchA2UReadiness()}
                            disabled={isCheckingReadiness}
                            className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-slate-200 text-[10px] font-bold uppercase"
                          >
                            {isCheckingReadiness ? 'Checking...' : 'Check Readiness'}
                          </button>
                          {piAuthUser?.uid && (
                            <button
                              type="button"
                              onClick={() => {
                                setA2uBatchRows((prev) => {
                                  const next = [...prev];
                                  next[0] = { ...next[0], uid: piAuthUser.uid };
                                  return next;
                                });
                              }}
                              className="px-2.5 py-1.5 rounded-lg bg-[#FFD700]/15 hover:bg-[#FFD700]/25 border border-[#FFD700]/40 text-[#FFD700] text-[10px] font-bold uppercase"
                            >
                              Use Current Signed-In Pioneer UID (Row 1)
                            </button>
                          )}
                        </div>
                      </div>

                      {a2uReadiness && (
                        <div className="p-3 rounded-lg bg-zinc-950 border border-zinc-800 text-[11px] flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-3">
                            <span className="text-emerald-400 font-bold">
                              Ready (MAPPED): {a2uReadiness.mappedCount} / {a2uReadiness.checklistCount}
                            </span>
                            <span className="text-amber-300 font-bold">
                              UNMAPPED: {a2uReadiness.unmappedCount}
                            </span>
                          </div>
                          <span className="text-slate-300 font-mono">
                            Completed Unique Ledger A2U: <strong className="text-[#FFD700]">{a2uReadiness.progressLabel}</strong>
                          </span>
                        </div>
                      )}

                      {a2uMappingNotice && (
                        <div
                          className={`p-3 rounded-lg border text-[11px] ${
                            a2uMappingNotice.type === 'success'
                              ? 'bg-emerald-950/30 border-emerald-500/40 text-emerald-300'
                              : 'bg-red-950/40 border-red-500/40 text-red-300'
                          }`}
                        >
                          {a2uMappingNotice.message}
                        </div>
                      )}

                      <div className="space-y-2.5">
                        {a2uBatchRows.map((row, idx) => {
                          const cleanAddr = row.walletAddress.replace(/[\r\n\s]+/g, '').trim().toUpperCase();
                          const readinessMatch = a2uReadiness?.wallets?.find((w) => w.walletAddress === cleanAddr);
                          const serverMapped = a2uStatus?.checklistWallets?.find(
                            (w) => w.walletAddress === cleanAddr
                          );
                          const mappedUid = readinessMatch?.mappedUid || serverMapped?.mappedUid || null;
                          const mappedSource = readinessMatch?.source || serverMapped?.source || null;
                          const isMapped = Boolean(mappedUid);
                          return (
                            <div key={idx} className="p-2.5 rounded-lg bg-zinc-950/70 border border-zinc-900 space-y-2">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
                                <div className="flex items-center gap-2">
                                  <span className="text-slate-400 font-bold uppercase">Wallet #{idx + 1}</span>
                                  <span
                                    className={`px-2 py-0.5 rounded font-bold uppercase border ${
                                      isMapped
                                        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                                        : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                                    }`}
                                  >
                                    {isMapped ? 'MAPPED' : 'UNMAPPED'}
                                  </span>
                                  {isMapped && mappedUid && (
                                    <span className="text-emerald-300/90 font-mono">
                                      UID: {mappedUid} ({mappedSource || 'mapped'})
                                    </span>
                                  )}
                                </div>
                              </div>
                              <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center">
                                <div className="md:col-span-4">
                                  <input
                                    type="text"
                                    value={row.walletAddress}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setA2uBatchRows((prev) =>
                                        prev.map((r, rIdx) => (rIdx === idx ? { ...r, walletAddress: val } : r))
                                      );
                                    }}
                                    placeholder={`Wallet #${idx + 1} Testnet Address (G...)`}
                                    aria-label={`Checklist Wallet ${idx + 1} Address`}
                                    className="w-full px-3 py-2 bg-zinc-950 border border-zinc-800 rounded-lg text-white text-[11px] font-mono focus:border-[#FFD700] outline-none"
                                  />
                                </div>
                                <div className="md:col-span-4 flex gap-1.5">
                                  <input
                                    type="text"
                                    value={row.uid}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setA2uBatchRows((prev) =>
                                        prev.map((r, rIdx) => (rIdx === idx ? { ...r, uid: val } : r))
                                      );
                                    }}
                                    placeholder={
                                      mappedUid
                                        ? `Mapped: ${mappedUid.slice(0, 12)}...`
                                        : 'Link UID (paste Pioneer uid)'
                                    }
                                    aria-label={`Link UID for Wallet ${idx + 1}`}
                                    className="w-full px-3 py-2 bg-zinc-950 border border-zinc-800 rounded-lg text-white text-[11px] focus:border-[#FFD700] outline-none"
                                  />
                                  <button
                                    type="button"
                                    disabled={linkingRowIdx !== null || !row.uid.trim()}
                                    onClick={() => handleSaveWalletMapping(idx)}
                                    className="px-2.5 py-2 rounded-lg bg-[#FFD700]/15 hover:bg-[#FFD700]/25 disabled:opacity-40 disabled:cursor-not-allowed border border-[#FFD700]/40 text-[#FFD700] text-[10px] font-bold uppercase whitespace-nowrap shrink-0"
                                  >
                                    {linkingRowIdx === idx ? 'Saving...' : 'Save Mapping'}
                                  </button>
                                </div>
                                <div className="md:col-span-1">
                                  <input
                                    type="number"
                                    step="0.01"
                                    min="0.01"
                                    max="10"
                                    value={row.amount}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setA2uBatchRows((prev) =>
                                        prev.map((r, rIdx) => (rIdx === idx ? { ...r, amount: val } : r))
                                      );
                                    }}
                                    placeholder="0.1"
                                    aria-label={`Checklist Wallet ${idx + 1} Amount`}
                                    className="w-full px-2 py-2 bg-zinc-950 border border-zinc-800 rounded-lg text-white text-[11px] focus:border-[#FFD700] outline-none"
                                  />
                                </div>
                                <div className="md:col-span-3">
                                  <input
                                    type="text"
                                    maxLength={28}
                                    value={row.memo}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setA2uBatchRows((prev) =>
                                        prev.map((r, rIdx) => (rIdx === idx ? { ...r, memo: val } : r))
                                      );
                                    }}
                                    placeholder="SIRWISE A2U test reward"
                                    aria-label={`Checklist Wallet ${idx + 1} Memo`}
                                    className="w-full px-3 py-2 bg-zinc-950 border border-zinc-800 rounded-lg text-white text-[11px] focus:border-[#FFD700] outline-none"
                                  />
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end pt-1">
                        <div className="sm:col-span-6">
                          <label className="text-[10px] text-slate-400 block mb-1 uppercase">
                            ADMIN_PASSWORD (optional if Admin session is already unlocked)
                          </label>
                          <input
                            type="password"
                            value={a2uBatchPassword}
                            onChange={(e) => setA2uBatchPassword(e.target.value)}
                            placeholder="Enter ADMIN_PASSWORD or leave blank to use active Admin session"
                            aria-label="Admin password for sequential A2U test"
                            className="w-full px-3 py-2 bg-zinc-950 border border-zinc-800 rounded-lg text-white text-xs focus:border-[#FFD700] outline-none"
                          />
                        </div>
                        <div className="sm:col-span-6 flex flex-wrap justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => void executeSequentialA2UBatch(true)}
                            disabled={isRunningA2uBatch || (mappedChecklistCount === 0 && a2uBatchRows.every((r) => !r.uid.trim()))}
                            className="px-4 py-2.5 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 disabled:cursor-not-allowed text-black font-black text-xs uppercase rounded-xl transition flex items-center justify-center gap-2"
                          >
                            <Send className="w-3.5 h-3.5" />
                            <span>{isRunningA2uBatch ? 'Running...' : `Run Mapped Only (${mappedChecklistCount})`}</span>
                          </button>
                          <button
                            type="submit"
                            disabled={isRunningA2uBatch}
                            className="px-4 py-2.5 bg-[#FFD700] hover:bg-yellow-400 disabled:opacity-60 disabled:cursor-not-allowed text-black font-black text-xs uppercase rounded-xl transition flex items-center justify-center gap-2"
                          >
                            <Send className="w-3.5 h-3.5" />
                            <span>{isRunningA2uBatch ? 'Running...' : `Run All (${a2uBatchRows.length})`}</span>
                          </button>
                        </div>
                      </div>

                      {a2uBatchReport && (
                        <div className="space-y-3 pt-2">
                          {a2uBatchReport.error && (
                            <div className="p-3 rounded-lg bg-red-950/40 border border-red-500/40 text-red-200 text-[11px]">
                              {a2uBatchReport.error}
                            </div>
                          )}
                          {a2uBatchReport.results && (
                            <div className="p-3 rounded-xl bg-zinc-950 border border-zinc-800 space-y-2">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                                <span className={a2uBatchReport.success ? 'text-emerald-400 font-bold uppercase' : 'text-amber-300 font-bold uppercase'}>
                                  Batch Report: {a2uBatchReport.completedCount ?? 0} Completed
                                  {typeof a2uBatchReport.skippedCount === 'number' && a2uBatchReport.skippedCount > 0
                                    ? ` • ${a2uBatchReport.skippedCount} Skipped (UNMAPPED)`
                                    : ''}
                                  {' '}/ {a2uBatchReport.totalCount ?? 0} Total
                                </span>
                                {a2uBatchReport.cleanedIncompletePayments && a2uBatchReport.cleanedIncompletePayments.length > 0 && (
                                  <span className="text-slate-400 text-[10px]">
                                    Cleaned {a2uBatchReport.cleanedIncompletePayments.length} incomplete payment(s) first
                                  </span>
                                )}
                              </div>
                              <div className="overflow-x-auto">
                                <table className="w-full text-left text-[10px]">
                                  <thead className="text-slate-400 uppercase border-b border-zinc-850">
                                    <tr>
                                      <th className="py-1.5 pr-2">walletAddress</th>
                                      <th className="py-1.5 pr-2">uid</th>
                                      <th className="py-1.5 pr-2">status</th>
                                      <th className="py-1.5 pr-2">paymentId</th>
                                      <th className="py-1.5">txid</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-zinc-900">
                                    {a2uBatchReport.results.map((r, i) => (
                                      <tr key={`${r.walletAddress || r.uid || i}`} className="align-top">
                                        <td className="py-2 pr-2 text-white font-mono break-all max-w-[150px]">{r.walletAddress || '—'}</td>
                                        <td className="py-2 pr-2 text-slate-300 break-all max-w-[120px]">{r.uid || '—'}</td>
                                        <td className="py-2 pr-2 max-w-[180px]">
                                          <span
                                            className={
                                              r.status === 'completed'
                                                ? 'text-emerald-400 font-bold uppercase'
                                                : r.status === 'skipped'
                                                  ? 'text-amber-300 font-bold uppercase'
                                                  : 'text-red-400 font-bold uppercase'
                                            }
                                          >
                                            {r.status}
                                          </span>
                                          {r.error && <div className="text-red-300/90 mt-0.5 break-words">{r.error}</div>}
                                        </td>
                                        <td className="py-2 pr-2 text-slate-300 break-all max-w-[140px]">{r.paymentId || '—'}</td>
                                        <td className="py-2 text-slate-300 break-all max-w-[160px]">{r.txid || '—'}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </form>

                    {/* Recent A2U Sends Log */}
                    <div className="bg-black rounded-xl border border-zinc-850 overflow-x-auto">
                      <div className="p-3 border-b border-zinc-850 flex justify-between items-center">
                        <span className="font-bold text-white uppercase">
                          A2U Testnet Payout Ledger ({a2uStatus?.uniqueCount ?? 0} / 5 Unique Wallets Completed)
                        </span>
                        <button
                          type="button"
                          onClick={() => fetchA2UStatus()}
                          className="text-[10px] text-[#FFD700] hover:underline"
                        >
                          Refresh Ledger
                        </button>
                      </div>
                      <table className="w-full text-left text-[11px]">
                        <thead className="bg-zinc-900 text-slate-400 uppercase text-[9px] border-b border-zinc-850">
                          <tr>
                            <th className="p-3">Time</th>
                            <th className="p-3">Recipient UID</th>
                            <th className="p-3">Amount</th>
                            <th className="p-3">paymentId / txid</th>
                            <th className="p-3">Status / Error</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-900 text-slate-300">
                          {(!a2uStatus?.payments || a2uStatus.payments.length === 0) ? (
                            <tr>
                              <td colSpan={5} className="p-4 text-center text-slate-500">
                                No A2U payouts sent yet in this session.
                              </td>
                            </tr>
                          ) : (
                            a2uStatus.payments.map((row) => (
                              <tr key={row.id} className="hover:bg-zinc-900/50 align-top">
                                <td className="p-3 text-slate-400 whitespace-nowrap">{row.createdAt}</td>
                                <td className="p-3 text-white font-bold break-all max-w-[160px]">{row.recipientUid}</td>
                                <td className="p-3 text-[#FFD700] whitespace-nowrap">{row.amount} Test-Pi</td>
                                <td className="p-3 text-[10px] space-y-1 max-w-[240px] break-all">
                                  <div><span className="text-slate-500">PID:</span> {row.paymentId || '—'}</div>
                                  <div><span className="text-slate-500">TXID:</span> {row.txid || '—'}</div>
                                </td>
                                <td className="p-3 text-[10px] max-w-[220px]">
                                  <span
                                    className={`px-2 py-0.5 rounded font-bold uppercase inline-block ${
                                      row.status === 'completed'
                                        ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                                        : row.status === 'failed'
                                          ? 'bg-red-500/15 text-red-400 border border-red-500/30'
                                          : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                                    }`}
                                  >
                                    {row.status}
                                  </span>
                                  {row.error && (
                                    <div className="text-red-400 mt-1 break-words">{row.error}</div>
                                  )}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                  );
                })()}

                {/* Admin-Only Pi Testnet Payment Test Button */}
                <div className="bg-black p-4 rounded-xl border border-[#FFD700]/30 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                  <div>
                    <div className="text-white font-bold uppercase text-xs">Admin Pi Testnet Payment Diagnostic (U2A)</div>
                    <div className="text-slate-400 text-[10px] mt-0.5">
                      Runs 1 Test-Pi payment against https://api.testnet.minepi.com without affecting live storefront unlocks.
                    </div>
                    {developerNotice && (
                      <div className="text-emerald-400 text-[11px] mt-2 font-sans">{developerNotice}</div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={handleAdminPiTestnetTest}
                    className="px-4 py-2.5 bg-[#FFD700] hover:bg-yellow-400 text-black font-black text-[11px] uppercase rounded-xl shrink-0 transition"
                  >
                    Pay with Pi - Testnet Test
                  </button>
                </div>

                {/* Tab: Users & Transactions */}
                {(adminActiveTab === 'users' || adminActiveTab === 'transactions') && (
                  <div className="bg-black rounded-xl border border-zinc-850 overflow-x-auto">
                    <div className="p-3 border-b border-zinc-850 flex justify-between items-center">
                      <span className="font-bold text-white uppercase">User Transactions & Registrations</span>
                      <button type="button" onClick={() => fetchAdminRecords()} className="text-[10px] text-[#FFD700] hover:underline">
                        Refresh Records
                      </button>
                    </div>
                    <table className="w-full text-left text-[11px]">
                      <thead className="bg-zinc-900 text-slate-400 uppercase text-[9px] border-b border-zinc-850">
                        <tr>
                          <th className="p-3">User ID</th>
                          <th className="p-3">Name & Email</th>
                          <th className="p-3">Phone & Country</th>
                          <th className="p-3">Status</th>
                          <th className="p-3">Device / IP</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-900 text-slate-300">
                        {adminUsers.map(user => (
                          <tr key={user.id} className="hover:bg-zinc-900/50">
                            <td className="p-3 text-white font-bold">{user.id}</td>
                            <td className="p-3">
                              <div className="text-white font-bold">{user.name}</div>
                              <div className="text-slate-500 text-[10px]">{user.email}</div>
                            </td>
                            <td className="p-3">{user.phone} ({user.country})</td>
                            <td className="p-3">
                              <span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 text-[9px]">
                                {user.status}
                              </span>
                            </td>
                            <td className="p-3 text-slate-400 text-[10px]">{user.device}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* Tab: Products */}
                {adminActiveTab === 'products' && (
                  <div className="bg-black rounded-xl border border-zinc-850 p-4 space-y-3">
                    <span className="font-bold text-white uppercase block">Official Products Catalog ({programmesList.length})</span>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {programmesList.map(prod => (
                        <div key={prod.id} className="p-3 bg-zinc-900/60 rounded-lg border border-zinc-800 flex justify-between items-center">
                          <div>
                            <div className="text-white font-bold">{prod.name}</div>
                            <div className="text-slate-500 text-[10px]">{prod.sku} • {prod.fileSize} • {prod.downloadCount}</div>
                          </div>
                          <span className="px-2 py-0.5 bg-yellow-500/10 text-[#FFD700] rounded text-[9px] uppercase">
                            {prod.category}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Tab: Fraud / Logs */}
                {(adminActiveTab === 'fraud' || adminActiveTab === 'logs') && (
                  <div className="bg-black rounded-xl border border-zinc-850 p-4 space-y-2">
                    <span className="font-bold text-white uppercase block">Compliance Audit Log Stream</span>
                    <div className="space-y-2 max-h-80 overflow-y-auto">
                      {adminLogs.map(log => (
                        <div key={log.id} className="p-2.5 bg-zinc-900/40 rounded border border-zinc-900 flex items-start gap-2">
                          <span className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-400 shrink-0 font-bold">
                            {log.severity.toUpperCase()}
                          </span>
                          <div>
                            <div className="text-slate-200">{log.action}</div>
                            <div className="text-slate-500 text-[9px]">{log.timestamp} • Operator: {log.user}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

              </div>
            )}

          </div>
        ) : null}

        {/* 2. COMPLIANCE PROTOCOL TAB (/compliance) */}
        {!adminPanelOpen && currentTab === 'compliance' && (
          <div className="space-y-8 animate-fade-in font-sans max-w-4xl mx-auto">
            <div className="bg-gradient-to-r from-zinc-950 via-[#0B132B] to-zinc-950 border border-[#FFD700]/30 rounded-3xl p-8 sm:p-10 shadow-2xl relative">
              <div className="flex items-center gap-3 mb-3">
                <ShieldCheck className="w-8 h-8 text-[#FFD700]" />
                <h1 className="text-2xl sm:text-3xl font-black font-montserrat text-white uppercase tracking-tight">
                  SIRWISE COMPLIANCE PROTOCOL & GOVERNANCE
                </h1>
              </div>
              <p className="text-xs sm:text-sm text-slate-300 leading-relaxed font-sans">
                Official chartered business registration RC BN3583778. Currently operating in Pi Testnet (Sandbox) for Pi Review — Test-Pi only, no real Pi is charged.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mt-8">
                <div className="p-4 bg-black/60 rounded-xl border border-zinc-800">
                  <span className="text-[10px] text-[#FFD700] uppercase font-bold block mb-1">REGULATORY CHARTER</span>
                  <div className="text-white font-bold text-sm">RC BN3583778</div>
                  <div className="text-[11px] text-slate-400 mt-1">Federal Republic of Nigeria Licensed</div>
                </div>
                <div className="p-4 bg-black/60 rounded-xl border border-zinc-800">
                  <span className="text-[10px] text-purple-400 uppercase font-bold block mb-1">PAYMENT ENVIRONMENT</span>
                  <div className="text-white font-bold text-sm">Pi Testnet (Sandbox)</div>
                  <div className="text-[11px] text-slate-400 mt-1">Test-Pi Only • No Real Pi Charged</div>
                </div>
                <div className="p-4 bg-black/60 rounded-xl border border-zinc-800">
                  <span className="text-[10px] text-emerald-400 uppercase font-bold block mb-1">DATA PRIVACY</span>
                  <div className="text-white font-bold text-sm">HTTPS / GDPR</div>
                  <div className="text-[11px] text-slate-400 mt-1">Session & Audit Monitoring Enforced</div>
                </div>
              </div>

              <div className="mt-6 p-4 bg-black/60 rounded-xl border border-zinc-800 text-xs text-slate-300 space-y-1.5">
                <div className="text-[10px] text-[#FFD700] uppercase font-bold">Verified Channels & Direct Support</div>
                <div>
                  PiNet Primary Portal: <a href="https://sirwisexa1186.pinet.com" target="_blank" rel="noopener noreferrer" className="text-[#FFD700] hover:underline">https://sirwisexa1186.pinet.com</a>
                </div>
                <div>
                  Web App Portal: <a href="https://sirwise.vercel.app" target="_blank" rel="noopener noreferrer" className="text-[#FFD700] hover:underline">https://sirwise.vercel.app</a>
                </div>
                <div>
                  Email: <a href="mailto:goyedagosmessenterprise@gmail.com" className="text-[#FFD700] hover:underline">goyedagosmessenterprise@gmail.com</a> • WhatsApp: <a href="https://wa.me/2348033584736" target="_blank" rel="noopener noreferrer" className="text-emerald-400 font-bold hover:underline">+2348033584736</a>
                </div>
              </div>

              <div className="mt-8 flex flex-wrap gap-3 pt-4 border-t border-zinc-800">
                <button
                  onClick={() => navigateTo('/privacy')}
                  className="px-4 py-2 bg-zinc-900 hover:bg-zinc-800 text-white font-bold text-xs rounded-xl font-montserrat uppercase transition"
                >
                  Privacy Policy
                </button>
                <button
                  onClick={() => navigateTo('/terms-of-service')}
                  className="px-4 py-2 bg-zinc-900 hover:bg-zinc-800 text-white font-bold text-xs rounded-xl font-montserrat uppercase transition"
                >
                  Terms of Service
                </button>
                <button
                  onClick={() => navigateTo('/admin')}
                  className="px-4 py-2 bg-[#FFD700]/10 hover:bg-[#FFD700]/20 text-[#FFD700] border border-[#FFD700]/30 font-bold text-xs rounded-xl font-montserrat uppercase transition"
                >
                  Admin Console & A2U Payouts
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 3. PRIVACY POLICY (/privacy) */}
        {!adminPanelOpen && currentTab === 'privacy' && (
          <div className="space-y-6 font-sans text-xs animate-fade-in max-w-4xl mx-auto bg-black/60 border border-zinc-850 rounded-2xl p-8">
            <button 
              onClick={() => navigateTo('/knowledge-hub')}
              className="flex items-center gap-1 text-[#FFD700] hover:underline mb-4 font-bold font-montserrat"
            >
              <ArrowLeft className="w-4 h-4" /> Back to Knowledge Hub
            </button>
            
            <h1 className="text-2xl font-black font-montserrat text-white uppercase">
              SIRWISE Global Privacy Policy & Data Protection Protocol
            </h1>
            <p className="text-slate-400 font-mono">Effective Date: January 1, 2026 • Charter License: RC BN3583778</p>

            <div className="space-y-4 text-slate-300 leading-relaxed font-sans">
              <h3 className="text-sm font-bold text-[#FFD700] uppercase font-montserrat">1. Introduction & Governance</h3>
              <p>
                SIRWISE operates the Global Digital Knowledge Hub in compliance with international GDPR protocols and registered commercial charter RC BN3583778. We are committed to safeguarding personal information, encrypted transactions, and corporate license records.
              </p>

              <h3 className="text-sm font-bold text-[#FFD700] uppercase font-montserrat">2. Information Collection</h3>
              <p>
                When you initiate an unlock or purchase on SIRWISE, we collect the necessary verification metadata including your legal name, business email address, contact telephone, resident country, and Pi username. Payments currently run in Pi Testnet (Sandbox) using Test-Pi only; no real Pi or credit card numbers are collected.
              </p>

              <h3 className="text-sm font-bold text-[#FFD700] uppercase font-montserrat">3. Security & Encryption Standards</h3>
              <p>
                All data in transit is served over HTTPS. Our servers employ access controls, audit trail monitoring, and automated anomaly detection.
              </p>

              <h3 className="text-sm font-bold text-[#FFD700] uppercase font-montserrat">4. Data Subject Rights & Official Contact</h3>
              <p>
                Users have the right to request access to their profile records, demand rectification of inaccurate data, or request permanent deletion of their account credentials. Contact proprietor Ifiok Enyiema via email (<a href="mailto:goyedagosmessenterprise@gmail.com" className="text-[#FFD700] underline">goyedagosmessenterprise@gmail.com</a>) or WhatsApp (<a href="https://wa.me/2348033584736" target="_blank" rel="noopener noreferrer" className="text-[#FFD700] underline">+2348033584736</a>).
              </p>
            </div>
          </div>
        )}

        {/* 4. TERMS OF SERVICE (/terms-of-service) */}
        {!adminPanelOpen && currentTab === 'terms' && (
          <div className="space-y-6 font-sans text-xs animate-fade-in max-w-4xl mx-auto bg-black/60 border border-zinc-850 rounded-2xl p-8">
            <button 
              onClick={() => navigateTo('/knowledge-hub')}
              className="flex items-center gap-1 text-[#FFD700] hover:underline mb-4 font-bold font-montserrat"
            >
              <ArrowLeft className="w-4 h-4" /> Back to Knowledge Hub
            </button>

            <h1 className="text-2xl font-black font-montserrat text-white uppercase">
              SIRWISE Terms of Service & Digital Asset License Agreement
            </h1>
            <p className="text-slate-400 font-mono">Charter License: RC BN3583778 • Governing Jurisdiction: Federal Republic of Nigeria</p>

            <div className="space-y-4 text-slate-300 leading-relaxed font-sans">
              <h3 className="text-sm font-bold text-[#FFD700] uppercase font-montserrat">1. Agreement to Terms</h3>
              <p>
                By accessing SIRWISE, browsing the Digital Knowledge Hub, or testing digital courses, e-books, templates, SaaS tools, or consulting sessions, you agree to be bound by these Terms of Service under charter RC BN3583778.
              </p>

              <h3 className="text-sm font-bold text-[#FFD700] uppercase font-montserrat">2. License Grant</h3>
              <p>
                Upon completed Pi Testnet (Sandbox) transaction callback, SIRWISE grants the tester a revocable, non-exclusive, non-transferable license to download and review the selected digital materials.
              </p>

              <h3 className="text-sm font-bold text-[#FFD700] uppercase font-montserrat">3. Intellectual Property Rights</h3>
              <p>
                All course curriculums, financial models, valuation spreadsheets, software interfaces, and AI Professor prompts are the proprietary intellectual property of SIRWISE Hub. Resale, redistribution, or unauthorized mirroring without written permission is strictly prohibited.
              </p>

              <h3 className="text-sm font-bold text-[#FFD700] uppercase font-montserrat">4. Testnet Sandbox Notice</h3>
              <p>
                This application is currently operating in Pi Testnet (Sandbox) mode for Pi Review. Only Test-Pi is used during checkout and no real Pi is charged.
              </p>
            </div>
          </div>
        )}

        {/* 5. KNOWLEDGE HUB MARKETPLACE (Root "/" & "/knowledge-hub") */}
        {!adminPanelOpen && currentTab === 'marketplace' && (
          <div className="space-y-8 animate-fade-in font-sans">

            {/* PORTAL CATEGORY MENU */}
            <div className="flex flex-wrap items-center justify-center gap-2 max-w-2xl mx-auto p-1.5 bg-black/60 rounded-2xl border border-zinc-800">
              {[
                { id: 'all', label: 'All Portals' },
                { id: 'courses', label: 'Courses' },
                { id: 'ebooks', label: 'Ebooks' },
                { id: 'templates', label: 'Templates' },
                { id: 'saas', label: 'SaaS' },
                { id: 'assets', label: 'Assets' },
                { id: 'consulting', label: 'Consulting' }
              ].map(cat => (
                <button
                  key={cat.id}
                  onClick={() => setMarketCategory(cat.id as any)}
                  className={`px-3.5 py-1.5 text-xs font-montserrat font-bold rounded-xl transition duration-200 ${
                    marketCategory === cat.id
                      ? 'bg-[#FFD700] text-[#0B132B] font-extrabold shadow-md shadow-[#FFD700]/20'
                      : 'text-slate-400 hover:text-white hover:bg-zinc-800/60'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>

            {downloadNotice && (
              <div className="max-w-3xl mx-auto p-3.5 rounded-xl bg-amber-950/50 border border-amber-500/40 text-amber-200 text-xs flex items-center justify-between gap-3">
                <span>{downloadNotice}</span>
                <button
                  type="button"
                  onClick={() => setDownloadNotice('')}
                  className="px-2.5 py-1 rounded bg-amber-500/20 text-amber-100 text-[10px] font-bold uppercase"
                >
                  Dismiss
                </button>
              </div>
            )}

            {/* 8 COURSE & PRODUCT CARDS GRID */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
              {filteredProducts.map(p => {
                const isProductUnlocked = isProductUnlockedCheck(p.id);
                const filename = p.downloadUrl.split('/').pop() || 'package.pdf';

                return (
                  <div 
                    key={p.id}
                    className="bg-zinc-950/70 border border-zinc-850 hover:border-[#FFD700]/40 rounded-2xl overflow-hidden flex flex-col justify-between shadow-xl group transition-all duration-300 hover:-translate-y-1 hover:shadow-2xl"
                  >
                    {/* High-Fidelity Clear Image (Never Blurred) */}
                    <div className="relative h-48 sm:h-52 overflow-hidden bg-black border-b border-zinc-900">
                      <img 
                        src={p.image} 
                        alt={p.altText} 
                        className="w-full h-full object-cover opacity-100 group-hover:scale-105 transition duration-500"
                        onError={(e) => {
                          e.currentTarget.src = "https://images.unsplash.com/photo-1451187580459-43490279c0fa?q=80&w=600";
                        }}
                      />
                      {isProductUnlocked ? (
                        <span className="absolute top-3 left-3 px-2.5 py-0.5 rounded-full bg-emerald-600/90 border border-emerald-400/50 text-white font-mono font-bold text-[9px] uppercase flex items-center gap-1">
                          <Unlock className="w-2.5 h-2.5" />
                          UNLOCKED
                        </span>
                      ) : (
                        <span className="absolute top-3 left-3 px-2.5 py-0.5 rounded-full bg-zinc-900/90 border border-amber-500/40 text-amber-300 font-mono font-bold text-[9px] uppercase flex items-center gap-1">
                          <Lock className="w-2.5 h-2.5" />
                          LOCKED
                        </span>
                      )}
                      <span className="absolute top-3 right-3 px-2 py-0.5 rounded-full bg-black/70 border border-[#FFD700]/30 text-[#FFD700] font-mono font-bold text-[9px] uppercase">
                        {p.category}
                      </span>
                    </div>

                    {/* Body Content */}
                    <div className="p-5 space-y-3.5 flex-grow">
                      <div className="text-[10px] text-yellow-500 font-mono font-bold tracking-widest uppercase flex items-center justify-between">
                        <span>{p.sku} • {p.fileSize}</span>
                        <span className="text-slate-400">{p.downloadCount}</span>
                      </div>

                      <h3 className="text-base font-bold text-white font-montserrat leading-snug group-hover:text-[#FFD700] transition duration-200">
                        {p.name}
                      </h3>

                      <p className="text-xs text-slate-400 leading-relaxed font-sans line-clamp-3">
                        {p.description}
                      </p>

                      <div className="border-t border-zinc-900 pt-3 space-y-1.5 font-sans text-[11px]">
                        <span className="text-[9px] text-slate-500 uppercase font-bold block font-montserrat">SPECIFICATIONS:</span>
                        {p.features.slice(0, 3).map((feat, idx) => (
                          <div key={idx} className="text-slate-300 flex items-start gap-1.5">
                            <span className="text-[#FFD700] font-bold">•</span>
                            <span className="truncate">{feat}</span>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Action / Buy / Unlock Button */}
                    <div className="p-4 border-t border-zinc-900 bg-zinc-950 flex gap-2">
                      {isProductUnlocked ? (
                        <a 
                          href={getAuthorizedDownloadUrl(p)}
                          download={filename}
                          onClick={(e) => handleProductDownload(e, p)}
                          className="w-full py-3 bg-emerald-600 hover:bg-emerald-500 text-white font-black text-xs rounded-xl flex items-center justify-center gap-2 transition duration-200 uppercase tracking-wider font-montserrat shadow-md shadow-emerald-600/20 hover:shadow-emerald-600/40 hover:-translate-y-0.5 text-center"
                        >
                          <Unlock className="w-3.5 h-3.5" />
                          <span>{downloadingProductId === p.id ? 'Preparing PDF...' : 'Unlocked • Download'}</span>
                        </a>
                      ) : (
                        <button 
                          onClick={() => handleBuyClick(p)}
                          className="w-full py-3 bg-[#FFD700] hover:bg-yellow-400 text-[#0B132B] font-black text-xs rounded-xl flex items-center justify-center gap-2 transition duration-200 uppercase tracking-wider font-montserrat shadow-md shadow-yellow-500/20 hover:shadow-yellow-500/40 hover:-translate-y-0.5 active:scale-95"
                        >
                          <Lock className="w-3.5 h-3.5" />
                          <span>Pay with Pi • {p.pricePI} Pi</span>
                        </button>
                      )}
                    </div>

                  </div>
                );
              })}
            </div>

          </div>
        )}

        {/* 6. DOWNLOADS PORTAL (/downloads) */}
        {!adminPanelOpen && currentTab === 'downloads' && (
          <div className="space-y-8 animate-fade-in font-sans">
            <div className="border-b border-zinc-800 pb-4">
              <h2 className="text-2xl font-black font-montserrat text-white uppercase">
                Licensed Downloads Portal
              </h2>
              <p className="text-xs text-slate-400 mt-1 font-sans">
                {verifiedUnlockedIds.length > 0 
                  ? `${verifiedUnlockedIds.length} licensed packages available for offline download.`
                  : 'All downloadable packages are locked until payment confirmation. Select any course or package in the Knowledge Hub to unlock.'}
              </p>
            </div>

            {downloadNotice && (
              <div className="p-3.5 rounded-xl bg-amber-950/50 border border-amber-500/40 text-amber-200 text-xs flex items-center justify-between gap-3">
                <span>{downloadNotice}</span>
                <button
                  type="button"
                  onClick={() => setDownloadNotice('')}
                  className="px-2.5 py-1 rounded bg-amber-500/20 text-amber-100 text-[10px] font-bold uppercase"
                >
                  Dismiss
                </button>
              </div>
            )}

            {verifiedUnlockedIds.length === 0 ? (
              <div className="text-center py-16 border border-zinc-850 rounded-2xl bg-zinc-950 p-6 max-w-lg mx-auto">
                <div className="w-14 h-14 bg-zinc-900 rounded-full flex items-center justify-center mx-auto mb-4 text-[#FFD700]">
                  <Lock className="w-6 h-6" />
                </div>
                <h3 className="text-base font-bold text-white mb-2 font-montserrat">Downloads Currently Locked</h3>
                <p className="text-xs text-slate-400 font-sans mb-6 leading-relaxed">
                  To release offline course kits, spreadsheet valuation packages, and software blueprints, complete payment via Pi Testnet (Sandbox) — Test-Pi Only.
                </p>
                <button
                  onClick={() => navigateTo('/knowledge-hub')}
                  className="px-6 py-3 bg-[#FFD700] hover:bg-yellow-400 text-[#0B132B] font-black text-xs rounded-xl uppercase tracking-wider font-montserrat transition duration-200 hover:-translate-y-0.5 shadow-md shadow-yellow-500/20"
                >
                  Browse Knowledge Hub & Unlock
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {programmesList
                  .filter(prod => isProductUnlockedCheck(prod.id))
                  .map(prod => {
                    const filename = prod.downloadUrl.split('/').pop() || 'package.pdf';
                    return (
                      <div key={prod.id} className="p-4 bg-zinc-950 border border-zinc-850 hover:border-emerald-500/30 rounded-xl flex items-center justify-between gap-4 transition duration-200">
                        <div className="space-y-1">
                          <div className="text-white font-bold text-sm font-montserrat">{prod.name}</div>
                          <div className="text-slate-400 text-xs font-mono">{prod.fileSize} • {prod.sku} • {prod.downloadCount}</div>
                        </div>
                        <a
                          href={getAuthorizedDownloadUrl(prod)}
                          download={filename}
                          onClick={(e) => handleProductDownload(e, prod)}
                          className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs rounded-lg uppercase font-montserrat flex items-center gap-1.5 shrink-0 transition duration-200 hover:-translate-y-0.5 shadow-md shadow-emerald-600/20"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>{downloadingProductId === prod.id ? 'Preparing...' : 'Download'}</span>
                        </a>
                      </div>
                    );
                  })}
              </div>
            )}
          </div>
        )}

        {/* 7. AI PROFESSOR INTERACTIVE PANEL (/ai-professor) */}
        {!adminPanelOpen && currentTab === 'professor' && (
          <div className="space-y-8 animate-fade-in font-sans">
            <div className="border-b border-zinc-800 pb-4">
              <h2 className="text-2xl font-black font-montserrat text-white uppercase flex items-center gap-2">
                <Sparkles className="w-6 h-6 text-[#FFD700]" />
                AI Professor Interactive Panel
              </h2>
              <p className="text-xs text-slate-400 mt-1 font-sans">
                Adaptive executive learning, corporate finance queries, and digital ledger guidance.
              </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              
              {/* Presets */}
              <div className="space-y-3">
                <div className="bg-zinc-950 border border-zinc-850 rounded-2xl p-4 space-y-3">
                  <h4 className="text-xs font-bold text-[#FFD700] uppercase tracking-wider font-montserrat">
                    Executive Scenarios
                  </h4>
                  <p className="text-[11px] text-slate-400">
                    Click any shortcut to query the AI Professor model:
                  </p>
                  <div className="space-y-2 pt-1 font-sans">
                    {[
                      "Professor, draft a corporate ledger audit template for checking system logs.",
                      "How do I structure a venture capital pitch deck for a SaaS bookkeeping app?",
                      "Provide a step-by-step corporate valuation checklist using DCF and NPV.",
                      "Explain the sovereign wealth asset diversification methodology."
                    ].map((prompt, i) => (
                      <button
                        key={i}
                        onClick={() => setChatPrompt(prompt)}
                        className="w-full text-left p-2.5 bg-black border border-zinc-850 hover:border-[#FFD700]/30 rounded-lg text-[11px] text-slate-300 transition duration-200 hover:-translate-y-0.5"
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Chat Terminal */}
              <div className="lg:col-span-2 bg-black border border-zinc-850 rounded-2xl p-5 h-[520px] flex flex-col justify-between shadow-2xl">
                <div className="flex items-center justify-between border-b border-zinc-850 pb-3 mb-3">
                  <span className="text-[10px] text-slate-400 uppercase font-bold font-montserrat">
                    AI Professor Active Terminal
                  </span>
                  <span className="text-[10px] text-emerald-400 flex items-center gap-1 font-mono">
                    <span className="w-1.5 h-1.5 bg-emerald-400 rounded-full animate-pulse" />
                    Online Node Active
                  </span>
                </div>

                <div className="flex-grow overflow-y-auto space-y-3 text-xs pr-2 font-sans">
                  {chatHistory.map((msg, i) => (
                    <div 
                      key={i}
                      className={`p-3.5 rounded-xl max-w-[85%] leading-relaxed ${
                        msg.role === 'user'
                          ? 'bg-[#0B132B] text-[#FFD700] ml-auto border border-zinc-800'
                          : 'bg-zinc-950 text-slate-200 mr-auto border border-zinc-900 whitespace-pre-line'
                      }`}
                    >
                      <strong className="block text-[9px] text-slate-500 uppercase mb-1 font-montserrat">
                        {msg.role === 'user' ? 'Scholar' : 'AI Professor'}
                      </strong>
                      {msg.text}
                    </div>
                  ))}
                  {isChatLoading && (
                    <div className="text-yellow-400 text-xs animate-pulse font-mono">
                      AI Professor is compiling answer...
                    </div>
                  )}
                </div>

                <form onSubmit={handleChatSubmit} className="pt-3 border-t border-zinc-850 flex gap-2">
                  <input 
                    type="text"
                    value={chatPrompt}
                    onChange={(e) => setChatPrompt(e.target.value)}
                    aria-label="Ask AI Professor about your course or blueprint"
                    className="flex-grow bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-2.5 text-xs text-white outline-none focus:border-[#FFD700] font-sans"
                  />
                  <button
                    type="submit"
                    disabled={isChatLoading}
                    className="px-4 py-2.5 bg-[#FFD700] hover:bg-yellow-400 text-black font-black text-xs rounded-xl uppercase font-montserrat transition duration-200 hover:-translate-y-0.5"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                </form>
              </div>

            </div>
          </div>
        )}

      </main>

      {/* SECURE CHECKOUT PORTAL MODAL (Navy Blue #0B132B + Gold #FFD700 Theme) */}
      {checkoutModalOpen && selectedProduct && (
        <div className="fixed inset-0 z-[99999] bg-[#0B132B]/95 backdrop-blur-md flex items-center justify-center p-4 animate-fade-in font-sans">
          <div className="bg-[#0B132B] border-2 border-[#FFD700] rounded-2xl w-full max-w-xl max-h-[95vh] overflow-y-auto shadow-2xl relative shadow-yellow-500/10">
            
            {/* Modal Header */}
            <div className="p-6 border-b border-zinc-800 bg-zinc-950 flex items-center justify-between">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <SirwiseLogo className="h-8 w-auto" showText={false} />
                  <h4 className="text-base font-black tracking-wider text-[#FFD700] font-montserrat">
                    SECURE PAYMENT PORTAL
                  </h4>
                </div>
                <p className="text-[11px] text-slate-300 font-sans italic">
                  “Global Digital Knowledge Hub powered by AI Professor.”
                </p>
              </div>
              <button 
                type="button"
                onClick={handleCloseCheckoutModal}
                className="p-1.5 rounded-full hover:bg-zinc-900 border border-zinc-800 text-slate-400 hover:text-white transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6 space-y-6 bg-[#0B132B]">
              
              {checkoutStatus ? (
                /* Verified Confirmation Modal — Only place green verification checkmark appears! */
                <div className="space-y-4 text-center py-6 font-sans animate-fade-in">
                  <div className="w-16 h-16 rounded-full flex items-center justify-center mx-auto bg-emerald-500/10 border-2 border-emerald-500/40 text-emerald-400 shadow-lg shadow-emerald-500/20">
                    <CheckCircle className="w-8 h-8" />
                  </div>
                  <h5 className="text-lg font-black uppercase text-emerald-400 font-montserrat tracking-wide">
                    {checkoutStatus.message}
                  </h5>
                  <p className="text-xs text-slate-300 font-sans leading-relaxed max-w-sm mx-auto">
                    Your clearance has been registered on the server. Your download packages are now unlocked.
                  </p>
                  <button 
                    type="button"
                    onClick={() => {
                      setCheckoutModalOpen(false);
                      navigateTo('/downloads');
                    }}
                    className="mt-4 px-6 py-3.5 bg-[#FFD700] hover:bg-yellow-400 text-[#0B132B] font-black text-xs rounded-xl transition duration-200 uppercase font-montserrat shadow-lg hover:shadow-yellow-500/30 hover:-translate-y-0.5"
                  >
                    Proceed to Licensed Downloads
                  </button>
                </div>
              ) : (
                <form onSubmit={executePayment} className="space-y-5">
                  
                  {/* Selected Asset Header */}
                  <div className="p-3.5 bg-black rounded-xl border border-zinc-800 flex items-center justify-between font-sans">
                    <div>
                      <span className="text-[10px] text-slate-500 uppercase block font-montserrat">Selected Product:</span>
                      <span className="text-xs font-bold text-white">{selectedProduct.name}</span>
                      <span className="text-[10px] text-yellow-500 block font-mono mt-0.5">{selectedProduct.fileSize} • {selectedProduct.downloadCount}</span>
                    </div>
                    <span className="text-[10px] px-2 py-0.5 bg-[#FFD700]/10 text-[#FFD700] rounded font-bold uppercase font-montserrat">
                      {selectedProduct.category}
                    </span>
                  </div>

                  {/* Step 1: Your Details */}
                  <div className="space-y-3 font-sans">
                    <span className="text-[11px] text-[#FFD700] uppercase block font-black border-b border-[#FFD700]/20 pb-1.5 tracking-wider font-montserrat">
                      Step 1: Your Details
                    </span>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="text-[10px] text-slate-400 block mb-1">Full Legal Name</label>
                        <input 
                          type="text" 
                          value={billingName}
                          onChange={(e) => setBillingName(e.target.value)}
                          aria-label="Full Legal Name"
                          className="w-full bg-black border border-zinc-800 rounded-lg px-3 py-2 text-xs text-white focus:border-[#FFD700] outline-none"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-slate-400 block mb-1">E-mail Address</label>
                        <input 
                          type="email" 
                          value={billingEmail}
                          onChange={(e) => setBillingEmail(e.target.value)}
                          aria-label="E-mail Address"
                          className="w-full bg-black border border-zinc-800 rounded-lg px-3 py-2 text-xs text-white focus:border-[#FFD700] outline-none"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-slate-400 block mb-1">Phone Number</label>
                        <input 
                          type="text" 
                          value={billingPhone}
                          onChange={(e) => setBillingPhone(e.target.value)}
                          aria-label="Phone Number"
                          className="w-full bg-black border border-zinc-800 rounded-lg px-3 py-2 text-xs text-white focus:border-[#FFD700] outline-none"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-slate-400 block mb-1">Country</label>
                        <input 
                          type="text" 
                          value={billingCountry}
                          onChange={(e) => setBillingCountry(e.target.value)}
                          aria-label="Country"
                          className="w-full bg-black border border-zinc-800 rounded-lg px-3 py-2 text-xs text-white focus:border-[#FFD700] outline-none"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Step 2: Payment Method (Pi Testnet Sandbox Only) */}
                  <div className="space-y-3 font-sans">
                    <div className="flex items-center justify-between border-b border-[#FFD700]/20 pb-1.5">
                      <span className="text-[11px] text-[#FFD700] uppercase font-black tracking-wider font-montserrat">
                        Step 2: Payment Method
                      </span>
                      {isPiBrowser && (
                        <span className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-[#FFD700] font-bold text-[9px]">
                          Pi Browser Detected
                        </span>
                      )}
                    </div>

                    {/* Pi Testnet (Sandbox) Honest Gateway */}
                    <div className="space-y-2.5">
                      <div className="p-3 rounded-xl border border-[#FFD700] bg-[#FFD700]/10 flex items-center justify-between gap-2">
                        <div>
                          <div className="font-bold text-xs text-white flex items-center gap-1.5 font-montserrat">
                            <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
                            {IS_PI_SANDBOX
                              ? 'Pi Testnet (Sandbox) - Test-Pi Only - No Real Pi Will Be Charged - For Pi Review'
                              : 'Pi Network Official Checkout'}
                          </div>
                          <div className="text-[10px] text-amber-300 mt-1 font-semibold">
                            {IS_PI_SANDBOX
                              ? `You are paying ${selectedProduct.pricePI} Test-Pi. This is a test.`
                              : `Total payable: ${selectedProduct.pricePI} Pi`}
                          </div>
                        </div>
                        {piAuthUser ? (
                          <span className="px-2.5 py-1 bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-[10px] font-black rounded-lg uppercase font-montserrat shrink-0">
                            {IS_PI_SANDBOX ? 'Pi Verified Testnet' : 'Pi Verified'}
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={handlePiAuth}
                            disabled={isPiAuthenticating}
                            className="px-2.5 py-1 bg-[#FFD700] hover:bg-yellow-400 text-black text-[10px] font-black rounded-lg uppercase font-montserrat transition shrink-0"
                          >
                            {isPiAuthenticating ? 'Signing in...' : 'Sign in with Pi'}
                          </button>
                        )}
                      </div>

                      {piNotice && !piNotice.toLowerCase().includes('app studio') && (
                        <div className="p-3 rounded-lg bg-red-950/40 border border-red-500/30 text-[11px] text-red-200 font-sans space-y-2">
                          <p>{piNotice}</p>
                          <button
                            type="button"
                            onClick={handleDismissCheckoutError}
                            className="px-3 py-1.5 bg-red-500/20 hover:bg-red-500/30 border border-red-400/40 text-red-100 font-bold text-[10px] rounded-md uppercase font-montserrat transition"
                          >
                            Dismiss
                          </button>
                        </div>
                      )}
                    </div>

                  </div>

                  {/* Test-Pi Checkout Notice */}
                  <div className="border-t border-[#FFD700]/10 pt-4">
                    <p className="text-[11px] text-center text-amber-300 font-sans font-semibold">
                      {IS_PI_SANDBOX
                        ? 'You are paying with Test-Pi. This is a test.'
                        : 'Verified Pi Wallet checkout. Unlock triggers immediately after blockchain completion.'}
                    </p>
                  </div>

                  {/* Step 3: Action Buttons */}
                  <div className="pt-2 flex flex-col sm:flex-row gap-3">
                    <button
                      type="submit"
                      disabled={isSubmittingCheckout}
                      data-payment-status={paymentStatus || 'idle'}
                      className="flex-1 py-3.5 bg-[#FFD700] hover:bg-yellow-400 disabled:opacity-60 disabled:cursor-not-allowed text-[#0B132B] font-black text-xs rounded-xl tracking-wider uppercase transition duration-200 shadow-lg shadow-yellow-500/20 hover:-translate-y-0.5 hover:shadow-yellow-500/40 font-montserrat"
                    >
                      {isSubmittingCheckout ? 'Verifying Transaction...' : 'Pay Now'}
                    </button>
                    <button
                      type="button"
                      onClick={handleCloseCheckoutModal}
                      className="px-6 py-3.5 bg-transparent border border-zinc-700 hover:border-zinc-500 text-slate-300 font-bold text-xs rounded-xl uppercase transition font-montserrat"
                    >
                      Cancel
                    </button>
                  </div>

                </form>
              )}

            </div>

          </div>
        </div>
      )}

      {/* VERIFIED PDF PACKAGE DOWNLOAD & OPEN MODAL (Ensures Android Pi Browser & PiNet save/open reliably) */}
      {activeDownloadModal && (
        <div className="fixed inset-0 z-[99999] bg-[#0B132B]/95 backdrop-blur-md flex items-center justify-center p-4 animate-fade-in font-sans">
          <div className="bg-[#0B132B] border-2 border-emerald-500/60 rounded-2xl w-full max-w-lg overflow-hidden shadow-2xl">
            <div className="p-5 border-b border-zinc-800 bg-zinc-950 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <FileText className="w-5 h-5 text-emerald-400" />
                <div>
                  <h4 className="text-sm font-black uppercase text-white font-montserrat">
                    Verified PDF Ready
                  </h4>
                  <p className="text-[11px] text-emerald-400 font-mono">
                    {activeDownloadModal.filename} • {activeDownloadModal.sizeKb}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeActiveDownloadModal}
                className="p-1.5 rounded-full hover:bg-zinc-900 border border-zinc-800 text-slate-400 hover:text-white transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="p-4 rounded-xl bg-black/70 border border-zinc-800 space-y-1">
                <div className="text-xs font-bold text-white font-montserrat">
                  {activeDownloadModal.product.name}
                </div>
                <div className="text-[11px] text-slate-400">
                  7-Page Institutional PDF Package • {activeDownloadModal.product.sku}
                </div>
              </div>

              <p className="text-xs text-slate-300 leading-relaxed">
                Your download has started automatically. If Pi Browser does not open the file sheet automatically, tap either verified button below to save or open the PDF directly.
              </p>

              <div className="flex flex-col sm:flex-row gap-3 pt-1">
                <a
                  href={activeDownloadModal.attachmentUrl}
                  download={activeDownloadModal.filename}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex-1 py-3 px-4 bg-emerald-600 hover:bg-emerald-500 text-white font-black text-xs rounded-xl flex items-center justify-center gap-2 uppercase font-montserrat transition"
                >
                  <Download className="w-4 h-4" />
                  <span>Save PDF File</span>
                </a>
                <a
                  href={activeDownloadModal.inlineUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex-1 py-3 px-4 bg-[#FFD700] hover:bg-yellow-400 text-[#0B132B] font-black text-xs rounded-xl flex items-center justify-center gap-2 uppercase font-montserrat transition"
                >
                  <ExternalLink className="w-4 h-4" />
                  <span>Open PDF Directly</span>
                </a>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* FOOTER — Compliance Footers matching exact specifications */}
      <footer className="bg-zinc-950 border-t border-zinc-900 py-12 px-4 mt-auto font-sans">
        <div className="max-w-7xl mx-auto grid grid-cols-1 md:grid-cols-4 gap-8">
          
          {/* Col 1: Brand Info */}
          <div className="space-y-4">
            <SirwiseLogo className="h-9 w-auto" showText={true} />
            <p className="text-[11px] text-slate-400 leading-relaxed font-sans">
              SIRWISE is an independent global digital knowledge, templates, and corporate consulting hub. Charter certificate registered under license number <strong>RC BN3583778</strong>.
            </p>
          </div>

          {/* Col 2: Hub Navigation */}
          <div className="space-y-3">
            <h5 className="text-xs font-bold text-[#FFD700] uppercase tracking-wider font-montserrat">Hub Navigation</h5>
            <ul className="space-y-2 text-[11px] text-slate-400">
              <li>
                <button onClick={() => navigateTo('/knowledge-hub')} className="hover:text-white transition">
                  • Digital Portals & Courses
                </button>
              </li>
              <li>
                <button onClick={() => navigateTo('/downloads')} className="hover:text-white transition">
                  • Licensed Downloads
                </button>
              </li>
              <li>
                <button onClick={() => navigateTo('/ai-professor')} className="hover:text-white transition">
                  • AI Professor Panel
                </button>
              </li>
              <li>
                <button onClick={() => navigateTo('/compliance')} className="hover:text-white transition">
                  • Compliance Protocol
                </button>
              </li>
            </ul>
          </div>

          {/* Col 3: Compliance Support & WhatsApp */}
          <div className="space-y-3">
            <h5 className="text-xs font-bold text-[#FFD700] uppercase tracking-wider font-montserrat">Compliance Support</h5>
            <p className="text-[11px] text-slate-400 leading-relaxed font-sans">
              Operated by <strong className="text-white">Ifiok Enyiema</strong>. Questions about verification or download releases? Email <a href="mailto:goyedagosmessenterprise@gmail.com" className="text-[#FFD700] hover:underline">goyedagosmessenterprise@gmail.com</a> or message WhatsApp <strong className="text-white">+2348033584736</strong>.
            </p>
            <div className="text-[10px] text-slate-400 space-y-1 font-mono">
              <div>PiNet: <a href="https://sirwisexa1186.pinet.com" target="_blank" rel="noopener noreferrer" className="text-[#FFD700] hover:underline">https://sirwisexa1186.pinet.com</a></div>
              <div>Web: <a href="https://sirwise.vercel.app" target="_blank" rel="noopener noreferrer" className="text-[#FFD700] hover:underline">https://sirwise.vercel.app</a></div>
            </div>
            <a 
              href="https://wa.me/2348033584736" 
              target="_blank" 
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold transition duration-200 hover:-translate-y-0.5 shadow-md font-montserrat"
            >
              <MessageSquare className="w-4 h-4" />
              WhatsApp +2348033584736
            </a>
          </div>

          {/* Col 4: Compliance Protocol & Legal */}
          <div className="space-y-4">
            <h5 className="text-xs font-bold text-[#FFD700] uppercase tracking-wider font-montserrat">Compliance Protocol</h5>
            
            <div className="flex flex-wrap gap-1.5">
              <span className="px-2 py-0.5 rounded bg-zinc-900 text-amber-300 text-[9px] border border-amber-500/30">
                {IS_PI_SANDBOX ? 'PI TESTNET (SANDBOX)' : 'PI MAINNET'}
              </span>
              <span className="px-2 py-0.5 rounded bg-zinc-900 text-slate-300 text-[9px] border border-zinc-800">
                {IS_PI_SANDBOX ? 'TEST-PI ONLY' : 'PI VERIFIED'}
              </span>
            </div>

            <ul className="space-y-1.5 text-[11px] text-slate-400 pt-1">
              <li>
                <button onClick={() => navigateTo('/privacy')} className="hover:text-[#FFD700] transition">
                  → Privacy Policy
                </button>
              </li>
              <li>
                <button onClick={() => navigateTo('/terms-of-service')} className="hover:text-[#FFD700] transition">
                  → Terms of Service
                </button>
              </li>
              <li>
                <button onClick={() => navigateTo('/admin')} className="text-zinc-400 hover:text-[#FFD700] text-[10px] transition">
                  → Admin Console & A2U Payouts
                </button>
              </li>
            </ul>
          </div>

        </div>

        {/* Global Compliance Footer Text */}
        <div className="max-w-7xl mx-auto mt-8 pt-6 border-t border-zinc-900 text-center text-[10px] text-slate-500 flex flex-col sm:flex-row items-center justify-between gap-4 font-mono">
          <span>© 2026 SIRWISE Hub. Registered charter license RC BN3583778. All Rights Reserved.</span>
          <span className="text-[#FFD700]">
            {IS_PI_SANDBOX
              ? 'Pi Testnet (Sandbox) • Test-Pi Only • No Real Pi Will Be Charged.'
              : 'SIRWISE Official Pi App • Charter License RC BN3583778.'}
          </span>
        </div>
      </footer>

    </div>
  );
}
