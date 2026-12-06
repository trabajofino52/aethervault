import React, { useState, useEffect, useCallback } from 'react';
import { useGame, OWNER_EMAIL } from '../context/GameContext';
import { soundFx } from '../utils/audio';
import {
  buildDeterministicVaultRecommendations,
  syncVaultConfigMetadataToFirestore
} from '../services/firestoreVaultService';
import { auth } from '../lib/firebase';
import {
  BtcpayWebhookEventRecord,
  CardGatewayProvider,
  NoKycUsdtGatewayId,
  OnRampProvider,
  PrimarySettlementRail,
  UsdtNetwork,
  VaultGatewayApisConfig,
  VaultNoKycAccount,
  VirtualCardBrand
} from '../types';
import {
  AlertCircle,
  Building2,
  CheckCircle2,
  ClipboardCheck,
  Coins,
  Copy,
  CreditCard,
  Database,
  KeyRound,
  ListChecks,
  Lock,
  Play,
  PlusCircle,
  QrCode,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Wallet,
  Webhook,
  Zap
} from 'lucide-react';

export const VaultConfigPanel: React.FC = () => {
  const {
    isOwner,
    userEmail,
    authToken,
    loginOwnerWithKey,
    payoutConfig,
    updatePayoutConfig,
    refreshPayoutConfigFromServer,
    vaultRetentionRate,
    redemptionFeeRate,
    transferFeeRate,
    transferLimitDailyPct,
    transferLimitWeeklyPct,
    transferLimitMonthlyPct,
    addNotification
  } = useGame();

  const [masterKeyInput, setMasterKeyInput] = useState('');
  const [vaultSection, setVaultSection] = useState<
    'apis' | 'withdraw_accounts' | 'webhooks_firestore' | 'recommendations_no_ai'
  >('apis');

  // --- Encrypted Gateway APIs State (No-KYC Stack + PayPal + On-Ramps + Virtual Cards) ---
  const [vaultApis, setVaultApis] = useState<VaultGatewayApisConfig>({
    btcpay: { enabled: true, serverUrl: '', storeId: '', apiKey: '', webhookSecret: '' },
    nowpayments: { enabled: true, apiKey: '', ipnSecret: '', sandbox: true },
    coingate: { enabled: true, apiToken: '', environment: 'sandbox' },
    cryptomus: { enabled: true, merchantId: '', paymentApiKey: '', payoutApiKey: '' },
    oxapay: { enabled: true, merchantApiKey: '', payoutApiKey: '', sandbox: true },
    plisio: { enabled: true, secretKey: '', sandbox: true },
    coinpayments: { enabled: true, publicKey: '', privateKey: '', ipnSecret: '', sandbox: true },
    shkeeper: { enabled: true, serverUrl: '', apiKey: '', payoutAddress: '' },
    blockonomics: { enabled: true, apiKey: '', xpubOrAddress: '' },
    mixpay: { enabled: true, clientId: '', clientSecret: '', settlementAsset: 'USDT' },
    paykassa: { enabled: true, shopId: '', shopPassword: '', apiId: '', apiPassword: '' },
    bithide: { enabled: true, serverUrl: '', apiKey: '', initiatorWallet: '' },
    noKycAccounts: [],
    paypal: {
      enabled: false,
      environment: 'sandbox',
      clientId: '',
      clientSecret: '',
      webhookId: '',
      merchantEmail: 'cobros@aethervault.io'
    },
    secretsDeferred: true,
    onramps: {
      activeProvider: 'NOWPAYMENTS_FIAT',
      moonpayPublicKey: '',
      moonpaySecretKey: '',
      transakApiKey: '',
      transakEnvironment: 'STAGING',
      banxaDomain: '',
      banxaApiKey: '',
      banxaSecret: ''
    },
    virtualCards: {
      preferredBrand: 'REDOTPAY',
      redotpayAccountId: '',
      redotpayDepositWallet: '',
      redotpayCardLabel: 'RedotPay Virtual Visa',
      redotpayApiKey: '',
      bybitUid: '',
      bybitDepositAddress: '',
      bybitCardLabel: 'Bybit Virtual Mastercard',
      bybitApiKey: '',
      bitpayMerchantToken: '',
      bitpayPayoutEmail: '',
      bitpayCardLabel: 'BitPay Prepaid Mastercard',
      wiseBusinessEmail: '',
      wiseProfileId: '',
      wiseIbanOrRouting: '',
      wiseApiToken: ''
    }
  });
  const [vaultApiFlags, setVaultApiFlags] = useState<Record<string, boolean>>({});
  const [isLoadingVaultApis, setIsLoadingVaultApis] = useState(false);
  const [isSavingVaultApis, setIsSavingVaultApis] = useState(false);
  const [isSavingAll, setIsSavingAll] = useState(false);
  const [testingGateway, setTestingGateway] = useState<
    | 'btcpay'
    | 'nowpayments'
    | 'coingate'
    | 'cryptomus'
    | 'oxapay'
    | 'plisio'
    | 'coinpayments'
    | 'shkeeper'
    | 'blockonomics'
    | 'mixpay'
    | 'paykassa'
    | 'bithide'
    | 'paypal'
    | null
  >(null);
  const [vaultFeedback, setVaultFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [copiedPaypalWebhook, setCopiedPaypalWebhook] = useState(false);

  // Multi-Account No-KYC USDT Manager Form State
  const [newAccGateway, setNewAccGateway] = useState<NoKycUsdtGatewayId>('CRYPTOMUS');
  const [newAccLabel, setNewAccLabel] = useState('');
  const [newAccNetwork, setNewAccNetwork] = useState<UsdtNetwork>('TRC20');
  const [newAccMerchantOrWallet, setNewAccMerchantOrWallet] = useState('');
  const [newAccApiKey, setNewAccApiKey] = useState('');
  const [newAccSecretKey, setNewAccSecretKey] = useState('');
  const [newAccNotes, setNewAccNotes] = useState('');

  const handleAddNoKycAccount = () => {
    const label = newAccLabel.trim() || `${newAccGateway} ${newAccNetwork} #${(vaultApis.noKycAccounts?.length || 0) + 1}`;
    const nextAcc: VaultNoKycAccount = {
      id: `nokyc_acc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      gateway: newAccGateway,
      accountLabel: label,
      merchantOrWalletId: newAccMerchantOrWallet.trim(),
      usdtNetwork: newAccNetwork,
      enabled: true,
      apiKey: newAccApiKey.trim() || undefined,
      secretKey: newAccSecretKey.trim() || undefined,
      notes: newAccNotes.trim() || undefined
    };
    setVaultApis(v => ({
      ...v,
      noKycAccounts: [...(v.noKycAccounts || []), nextAcc]
    }));
    setNewAccLabel('');
    setNewAccMerchantOrWallet('');
    setNewAccApiKey('');
    setNewAccSecretKey('');
    setNewAccNotes('');
    soundFx.playClick();
  };

  const handleToggleNoKycAccount = (id: string) => {
    setVaultApis(v => ({
      ...v,
      noKycAccounts: (v.noKycAccounts || []).map(acc => (acc.id === id ? { ...acc, enabled: !acc.enabled } : acc))
    }));
  };

  const handleRemoveNoKycAccount = (id: string) => {
    setVaultApis(v => ({
      ...v,
      noKycAccounts: (v.noKycAccounts || []).filter(acc => acc.id !== id)
    }));
  };

  // --- Encrypted Withdrawal / Settlement Accounts State (USDT / BTC / PayPal / IBAN) ---
  const [trc20, setTrc20] = useState(payoutConfig.usdtTrc20Address);
  const [erc20, setErc20] = useState(payoutConfig.usdtErc20Address);
  const [bep20, setBep20] = useState(payoutConfig.usdtBep20Address || payoutConfig.usdtErc20Address);
  const [btcAddress, setBtcAddress] = useState(
    payoutConfig.btcAddress || 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh'
  );
  const [binancePayId, setBinancePayId] = useState(payoutConfig.binancePayId || '');
  const [autoConvertToUsdt, setAutoConvertToUsdt] = useState(payoutConfig.autoConvertToUsdt ?? true);
  const [paypal, setPaypal] = useState(payoutConfig.paypalEmail);
  const [paypalMode, setPaypalMode] = useState<'BUSINESS' | 'PERSONAL'>(payoutConfig.paypalMode || 'BUSINESS');
  const [cardGatewayProvider, setCardGatewayProvider] = useState<CardGatewayProvider>(
    payoutConfig.cardGatewayProvider || 'NOWPAYMENTS_CARD_TO_CRYPTO'
  );
  const [primarySettlementRail, setPrimarySettlementRail] = useState<PrimarySettlementRail>(
    payoutConfig.primarySettlementRail || 'USDT'
  );
  const [vmTestModeEnabled, setVmTestModeEnabled] = useState<boolean>(payoutConfig.vmTestModeEnabled ?? true);
  const [iban, setIban] = useState(payoutConfig.bankIbanSwift);
  const [holder, setHolder] = useState(payoutConfig.bankAccountHolder);
  const [merchant, setMerchant] = useState(payoutConfig.merchantName);
  const [isSavingWithdrawAccounts, setIsSavingWithdrawAccounts] = useState(false);
  const [withdrawAccountsSaved, setWithdrawAccountsSaved] = useState(false);

  // --- BTCPay Server Webhooks -> SQLite WAL Atomic Sync State ---
  const [webhookEvents, setWebhookEvents] = useState<BtcpayWebhookEventRecord[]>([]);
  const [isLoadingWebhooks, setIsLoadingWebhooks] = useState(false);
  const [isSimulatingWebhook, setIsSimulatingWebhook] = useState(false);
  const [copiedWebhookUrl, setCopiedWebhookUrl] = useState(false);
  const [simEmail, setSimEmail] = useState('tester01@vm.aethervault.local');
  const [simCoins, setSimCoins] = useState('100');
  const [simUsd, setSimUsd] = useState('80');
  const [simEventType, setSimEventType] = useState<'InvoiceSettled' | 'InvoicePaymentSettled' | 'InvoiceProcessing' | 'ManualTest'>('InvoiceSettled');
  const [simFeedback, setSimFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [isApplyingRecs, setIsApplyingRecs] = useState(false);
  const [recFeedback, setRecFeedback] = useState<{ ok: boolean; message: string } | null>(null);

  // Sync local withdrawal form when global payoutConfig updates from server
  useEffect(() => {
    setTrc20(payoutConfig.usdtTrc20Address);
    setErc20(payoutConfig.usdtErc20Address);
    setBep20(payoutConfig.usdtBep20Address || payoutConfig.usdtErc20Address);
    setBtcAddress(payoutConfig.btcAddress || 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh');
    setBinancePayId(payoutConfig.binancePayId || '');
    setAutoConvertToUsdt(payoutConfig.autoConvertToUsdt ?? true);
    setPaypal(payoutConfig.paypalEmail);
    setPaypalMode(payoutConfig.paypalMode || 'BUSINESS');
    setCardGatewayProvider(payoutConfig.cardGatewayProvider || 'NOWPAYMENTS_CARD_TO_CRYPTO');
    setPrimarySettlementRail(payoutConfig.primarySettlementRail || 'USDT');
    setVmTestModeEnabled(payoutConfig.vmTestModeEnabled ?? true);
    setIban(payoutConfig.bankIbanSwift);
    setHolder(payoutConfig.bankAccountHolder);
    setMerchant(payoutConfig.merchantName);
  }, [payoutConfig]);

  const fetchVaultApis = useCallback(async () => {
    if (!authToken) return;
    setIsLoadingVaultApis(true);
    try {
      const res = await fetch('/api/admin/vault-apis', {
        headers: { Authorization: `Bearer ${authToken}` }
      });
      if (res.ok) {
        const data = (await res.json()) as {
          config?: VaultGatewayApisConfig;
          configuredFlags?: Record<string, boolean>;
        };
        if (data.config) setVaultApis(data.config);
        if (data.configuredFlags) setVaultApiFlags(data.configuredFlags);
      }
    } catch {
      // ignore network error cleanly
    } finally {
      setIsLoadingVaultApis(false);
    }
  }, [authToken]);

  const fetchBtcpayWebhooks = useCallback(async () => {
    if (!authToken) return;
    setIsLoadingWebhooks(true);
    try {
      const res = await fetch('/api/admin/btcpay/webhooks', {
        headers: { Authorization: `Bearer ${authToken}` }
      });
      if (res.ok) {
        const data = (await res.json()) as { events?: BtcpayWebhookEventRecord[] };
        if (Array.isArray(data.events)) {
          setWebhookEvents(data.events);
        }
      }
    } catch {
      // ignore network error
    } finally {
      setIsLoadingWebhooks(false);
    }
  }, [authToken]);

  useEffect(() => {
    if (isOwner && authToken) {
      fetchVaultApis();
      fetchBtcpayWebhooks();
    }
  }, [isOwner, authToken, fetchVaultApis, fetchBtcpayWebhooks]);

  const handleSimulateBtcpayWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authToken) return;
    setIsSimulatingWebhook(true);
    setSimFeedback(null);
    try {
      const coinsNum = Math.max(1, Number(simCoins) || 100);
      const usdNum = Math.max(1, Number(simUsd) || Math.round(coinsNum * 0.8 * 100) / 100);
      const res = await fetch('/api/admin/btcpay/webhooks/simulate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({
          userEmail: simEmail.trim(),
          coinsAmount: coinsNum,
          amountUSD: usdNum,
          eventType: simEventType
        })
      });
      const data = (await res.json()) as {
        ok?: boolean;
        message?: string;
        event?: BtcpayWebhookEventRecord;
        hmacHeaderPreview?: string;
        error?: string;
      };
      if (res.ok && data.event) {
        soundFx.playCoinChime();
        setSimFeedback({
          ok: true,
          message: `${data.message} (${data.hmacHeaderPreview || 'HMAC-SHA256 OK'})`
        });
        await fetchBtcpayWebhooks();
      } else {
        setSimFeedback({ ok: false, message: data.error || 'No se pudo procesar la simulación de webhook.' });
      }
    } catch {
      setSimFeedback({ ok: false, message: 'Error de red ejecutando /api/admin/btcpay/webhooks/simulate.' });
    } finally {
      setIsSimulatingWebhook(false);
    }
  };

  const handleApplyAllRecommendations = async () => {
    if (!authToken) return;
    setIsApplyingRecs(true);
    setRecFeedback(null);
    try {
      const res = await fetch('/api/admin/vault/apply-recommendations', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authToken}`
        }
      });
      const data = (await res.json()) as {
        ok?: boolean;
        apis?: { config?: VaultGatewayApisConfig; configuredFlags?: Record<string, boolean> };
        message?: string;
        error?: string;
      };
      if (res.ok && data.ok) {
        if (data.apis?.config) setVaultApis(data.apis.config);
        if (data.apis?.configuredFlags) setVaultApiFlags(data.apis.configuredFlags);
        await refreshPayoutConfigFromServer();
        soundFx.playBiometricSuccess();
        setRecFeedback({
          ok: true,
          message:
            data.message ||
            'Todas las sugerencias seguras y la clave unificada en HMAC/Bóveda fueron aplicadas correctamente.'
        });
        addNotification(
          'Sugerencias Aplicadas',
          'Configuración anti-congelamiento, Webhook HMAC unificado y límite 30% verificados.',
          'success'
        );
      } else {
        setRecFeedback({ ok: false, message: data.error || 'No se pudieron aplicar las sugerencias.' });
      }
    } catch {
      setRecFeedback({ ok: false, message: 'Error de red aplicando recomendaciones seguras.' });
    } finally {
      setIsApplyingRecs(false);
    }
  };

  const syncFirestoreSafeMetadata = async (cfg: VaultGatewayApisConfig) => {
    try {
      if (auth.currentUser && auth.currentUser.email?.toLowerCase() === OWNER_EMAIL.toLowerCase()) {
        await syncVaultConfigMetadataToFirestore({ ownerUser: auth.currentUser, vaultApis: cfg });
      }
    } catch {
      // SQLite WAL remains authoritative even if Google session is offline
    }
  };

  const executeSaveAllVault = async (overrideApis?: VaultGatewayApisConfig) => {
    if (!authToken) return;
    const apisPayload = overrideApis || vaultApis;
    setIsSavingAll(true);
    setVaultFeedback(null);
    try {
      const res = await fetch('/api/admin/vault/save-all', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({
          vaultApis: { ...apisPayload, secretsDeferred: true },
          payoutConfig: {
            usdtTrc20Address: trc20.trim(),
            usdtErc20Address: erc20.trim(),
            usdtBep20Address: bep20.trim(),
            btcAddress: btcAddress.trim(),
            binancePayId: binancePayId.trim(),
            autoConvertToUsdt,
            paypalEmail: paypal.trim(),
            paypalMode,
            cardGatewayProvider,
            primarySettlementRail,
            vmTestModeEnabled,
            bankIbanSwift: iban.trim(),
            bankAccountHolder: holder.trim(),
            merchantName: merchant.trim()
          }
        })
      });
      const data = (await res.json()) as {
        ok?: boolean;
        config?: VaultGatewayApisConfig;
        configuredFlags?: Record<string, boolean>;
        message?: string;
        error?: string;
      };
      if (res.ok && data.ok) {
        const finalCfg = data.config || apisPayload;
        if (data.config) setVaultApis(data.config);
        if (data.configuredFlags) setVaultApiFlags(data.configuredFlags);
        await syncFirestoreSafeMetadata(finalCfg);
        await refreshPayoutConfigFromServer();
        setWithdrawAccountsSaved(true);
        setTimeout(() => setWithdrawAccountsSaved(false), 3000);
        soundFx.playBiometricSuccess();
        setVaultFeedback({
          ok: true,
          message:
            data.message ||
            '¡Todo guardado y cifrado! Pasarelas No-KYC, cuentas USDT y bóveda guardadas (los Secret pendientes podrás ingresarlos después).'
        });
        addNotification(
          'Todo Guardado en Bóveda',
          'Pasarelas No-KYC y cuentas de retiro cifradas con AES-256-GCM en SQLite WAL.',
          'success'
        );
      } else {
        setVaultFeedback({ ok: false, message: data.error || 'No se pudo guardar toda la bóveda.' });
      }
    } catch {
      setVaultFeedback({ ok: false, message: 'Error de red guardando la configuración completa.' });
    } finally {
      setIsSavingAll(false);
    }
  };

  const handleEnableAllNoKycAndSave = async () => {
    const nextApis: VaultGatewayApisConfig = {
      ...vaultApis,
      btcpay: { ...vaultApis.btcpay, enabled: true },
      nowpayments: { ...vaultApis.nowpayments, enabled: true },
      coingate: { ...vaultApis.coingate, enabled: true },
      cryptomus: { ...vaultApis.cryptomus, enabled: true },
      oxapay: { ...vaultApis.oxapay, enabled: true },
      plisio: { ...vaultApis.plisio, enabled: true },
      coinpayments: { ...(vaultApis.coinpayments || { publicKey: '', privateKey: '', ipnSecret: '', sandbox: true }), enabled: true },
      shkeeper: { ...(vaultApis.shkeeper || { serverUrl: '', apiKey: '', payoutAddress: '' }), enabled: true },
      blockonomics: { ...(vaultApis.blockonomics || { apiKey: '', xpubOrAddress: '' }), enabled: true },
      mixpay: { ...(vaultApis.mixpay || { clientId: '', clientSecret: '', settlementAsset: 'USDT' }), enabled: true },
      paykassa: { ...(vaultApis.paykassa || { shopId: '', shopPassword: '', apiId: '', apiPassword: '' }), enabled: true },
      bithide: { ...(vaultApis.bithide || { serverUrl: '', apiKey: '', initiatorWallet: '' }), enabled: true },
      noKycAccounts: (vaultApis.noKycAccounts || []).map(acc => ({ ...acc, enabled: true })),
      secretsDeferred: true
    };
    setVaultApis(nextApis);
    setAutoConvertToUsdt(true);
    setPrimarySettlementRail('USDT');
    await executeSaveAllVault(nextApis);
  };

  const handleSaveVaultApis = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authToken) return;
    setIsSavingVaultApis(true);
    setVaultFeedback(null);
    try {
      const res = await fetch('/api/admin/vault-apis', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify(vaultApis)
      });
      const data = (await res.json()) as {
        ok?: boolean;
        config?: VaultGatewayApisConfig;
        configuredFlags?: Record<string, boolean>;
        error?: string;
      };
      if (res.ok && data.ok) {
        const finalCfg = data.config || vaultApis;
        if (data.config) setVaultApis(data.config);
        if (data.configuredFlags) setVaultApiFlags(data.configuredFlags);
        await syncFirestoreSafeMetadata(finalCfg);
        await refreshPayoutConfigFromServer();
        soundFx.playBiometricSuccess();
        setVaultFeedback({
          ok: true,
          message:
            'Las 12 pasarelas No-KYC USDT, cuentas adicionales, On-Ramps y tarjetas se guardaron en bóveda AES-256-GCM (sin exigir secrets pendientes).'
        });
        addNotification(
          'VaultConfigPanel Actualizado',
          'Las 12 pasarelas No-KYC y cuentas USDT fueron guardadas de forma segura.',
          'success'
        );
      } else {
        setVaultFeedback({ ok: false, message: data.error || 'Error guardando APIs en bóveda.' });
      }
    } catch {
      setVaultFeedback({ ok: false, message: 'No se pudo conectar con el servidor de bóveda.' });
    } finally {
      setIsSavingVaultApis(false);
    }
  };

  const handleTestGatewayApi = async (
    target:
      | 'btcpay'
      | 'nowpayments'
      | 'coingate'
      | 'cryptomus'
      | 'oxapay'
      | 'plisio'
      | 'coinpayments'
      | 'shkeeper'
      | 'blockonomics'
      | 'mixpay'
      | 'paykassa'
      | 'bithide'
      | 'paypal'
  ) => {
    if (!authToken) return;
    setTestingGateway(target);
    setVaultFeedback(null);
    try {
      const res = await fetch('/api/admin/vault-apis/test', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({ target })
      });
      const data = (await res.json()) as { ok?: boolean; message?: string };
      setVaultFeedback({
        ok: Boolean(data.ok),
        message: data.message || (data.ok ? 'Conexión verificada correctamente.' : 'Error probando la pasarela.')
      });
      if (data.ok) soundFx.playCoinChime();
    } catch {
      setVaultFeedback({ ok: false, message: 'Error de red probando la conexión de la pasarela.' });
    } finally {
      setTestingGateway(null);
    }
  };

  const handleSaveWithdrawAccounts = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingWithdrawAccounts(true);
    try {
      await updatePayoutConfig({
        usdtTrc20Address: trc20.trim(),
        usdtErc20Address: erc20.trim(),
        usdtBep20Address: bep20.trim(),
        btcAddress: btcAddress.trim(),
        binancePayId: binancePayId.trim(),
        autoConvertToUsdt,
        paypalEmail: paypal.trim(),
        paypalMode,
        cardGatewayProvider,
        primarySettlementRail,
        vmTestModeEnabled,
        maxVmTesters: 10,
        bankIbanSwift: iban.trim(),
        bankAccountHolder: holder.trim(),
        merchantName: merchant.trim()
      });
      setWithdrawAccountsSaved(true);
      soundFx.playBiometricSuccess();
      addNotification(
        'Cuentas de Retiro Cifradas',
        'Tus direcciones USDT, BTC, PayPal e IBAN quedaron guardadas con cifrado AES-256-GCM.',
        'success'
      );
      setTimeout(() => setWithdrawAccountsSaved(false), 3000);
    } finally {
      setIsSavingWithdrawAccounts(false);
    }
  };

  // Exclusive Owner Guard
  const isStrictlyOwner = isOwner && userEmail.toLowerCase() === OWNER_EMAIL.toLowerCase();
  if (!isStrictlyOwner) {
    return (
      <div className="p-8 rounded-3xl bg-slate-950 border border-rose-500/40 text-center space-y-3 shadow-2xl">
        <div className="w-14 h-14 mx-auto rounded-2xl bg-rose-500/15 border border-rose-500/40 flex items-center justify-center text-rose-400">
          <ShieldAlert className="w-7 h-7" />
        </div>
        <h2 className="text-lg font-extrabold text-rose-200 font-display">
          Acceso Exclusivo del Propietario — VaultConfigPanel
        </h2>
        <p className="text-xs text-slate-400 max-w-md mx-auto">
          Este módulo administrativo está bloqueado criptográficamente y solo puede ser abierto por la cuenta maestra{' '}
          <span className="text-amber-300 font-mono">{OWNER_EMAIL}</span>.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      {/* Header & Security Rules Banner */}
      <div className="p-6 rounded-3xl bg-slate-900 border border-amber-500/35 space-y-5 shadow-xl">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-800">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-bold text-slate-100 font-display flex items-center gap-2">
                <KeyRound className="w-5 h-5 text-amber-400" />
                VaultConfigPanel — Bóveda Maestra Cifrada
              </h2>
              <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                AES-256-GCM + Salt E2EE
              </span>
              <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 flex items-center gap-1">
                <Database className="w-3 h-3" />
                SQLite WAL (data/aethervault.db)
              </span>
              <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded border flex items-center gap-1 bg-emerald-500/15 text-emerald-300 border-emerald-500/40">
                <ShieldCheck className="w-3 h-3" />
                Persistencia Local Activa
              </span>
            </div>
            <p className="text-xs text-slate-400 max-w-3xl leading-relaxed">
              Panel exclusivo para <strong className="text-amber-300">{OWNER_EMAIL}</strong>. Administra de forma cifrada en <strong>SQLite</strong> las claves API de{' '}
              <strong>BTCPay Server</strong>, webhooks de confirmación blockchain,{' '}
              <strong>NOWPayments</strong>, <strong>CoinGate</strong>, <strong>PayPal</strong>, cuentas <strong>USDT / BTC / PayPal / IBAN</strong> y reglas fijas sin IA.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setVaultSection('apis')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition flex items-center gap-1.5 ${
                vaultSection === 'apis'
                  ? 'bg-amber-500 text-slate-950 border-amber-400 shadow'
                  : 'bg-slate-950 text-slate-300 border-slate-800 hover:border-slate-700'
              }`}
            >
              <Server className="w-3.5 h-3.5" />
              <span>Claves API & Tarjetas</span>
            </button>
            <button
              type="button"
              onClick={() => setVaultSection('withdraw_accounts')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition flex items-center gap-1.5 ${
                vaultSection === 'withdraw_accounts'
                  ? 'bg-emerald-500 text-slate-950 border-emerald-400 shadow'
                  : 'bg-slate-950 text-slate-300 border-slate-800 hover:border-slate-700'
              }`}
            >
              <Wallet className="w-3.5 h-3.5" />
              <span>Cuentas de Retiro</span>
            </button>
            <button
              type="button"
              onClick={() => setVaultSection('webhooks_firestore')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition flex items-center gap-1.5 ${
                vaultSection === 'webhooks_firestore'
                  ? 'bg-cyan-500 text-slate-950 border-cyan-400 shadow'
                  : 'bg-slate-950 text-slate-300 border-slate-800 hover:border-slate-700'
              }`}
            >
              <Webhook className="w-3.5 h-3.5" />
              <span>Webhooks BTCPay → SQLite</span>
            </button>
            <button
              type="button"
              onClick={() => setVaultSection('recommendations_no_ai')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition flex items-center gap-1.5 ${
                vaultSection === 'recommendations_no_ai'
                  ? 'bg-indigo-500 text-white border-indigo-400 shadow'
                  : 'bg-slate-950 text-slate-300 border-slate-800 hover:border-slate-700'
              }`}
            >
              <ListChecks className="w-3.5 h-3.5" />
              <span>Recomendaciones (Sin IA)</span>
            </button>
            {authToken && vaultSection === 'apis' && (
              <button
                type="button"
                onClick={fetchVaultApis}
                disabled={isLoadingVaultApis}
                className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-200 flex items-center gap-1.5 transition"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoadingVaultApis ? 'animate-spin' : ''}`} />
                <span>Recargar</span>
              </button>
            )}
            {authToken && (
              <button
                type="button"
                onClick={() => void executeSaveAllVault()}
                disabled={isSavingAll}
                className="px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 hover:from-emerald-400 hover:to-cyan-400 text-slate-950 font-black text-xs uppercase tracking-wider shadow-lg flex items-center gap-1.5 transition active:scale-95 disabled:opacity-60"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>{isSavingAll ? 'Guardando Todo...' : 'GUARDA TODO'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Active Security Policy Strip: 30% Withdrawal Cap & Owner-Only Authorization */}
        <div className="p-3.5 rounded-2xl bg-gradient-to-r from-emerald-950/40 via-slate-950 to-amber-950/30 border border-emerald-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-emerald-300 font-semibold">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span>
              Regla de Retiros Activa en Servidor & PostgreSQL: Clientes limitados a un máximo del{' '}
              <strong className="text-amber-300">30% de su saldo</strong> +{' '}
              <strong className="text-cyan-300">autorización obligatoria</strong> de {OWNER_EMAIL}.
            </span>
          </div>
          <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-300 shrink-0">
            TRIGGER + RLS ENFORCED
          </span>
        </div>

        {!authToken ? (
          <div className="p-6 rounded-2xl bg-slate-950/90 border border-amber-500/40 space-y-4">
            <div className="flex items-start gap-3">
              <Lock className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-amber-300">Desbloqueo Criptográfico de Bóveda Requerido</h3>
                <p className="text-xs text-slate-400">
                  Valida tu Clave Maestra de Propietario ({OWNER_EMAIL}) para descifrar y editar APIs, cuentas USDT/BTC/PayPal y tarjetas virtuales.
                </p>
              </div>
            </div>
            <form
              onSubmit={async e => {
                e.preventDefault();
                if (!masterKeyInput.trim()) return;
                const ok = await loginOwnerWithKey(masterKeyInput.trim());
                if (ok) setMasterKeyInput('');
              }}
              className="flex flex-col sm:flex-row gap-2 max-w-xl"
            >
              <input
                type="password"
                value={masterKeyInput}
                onChange={e => setMasterKeyInput(e.target.value)}
                placeholder="Ingresa la Clave Maestra del Propietario..."
                className="flex-1 px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-xs text-slate-100 focus:outline-none focus:border-amber-400 font-mono"
              />
              <button
                type="submit"
                className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs uppercase tracking-wider transition"
              >
                Desbloquear Bóveda
              </button>
            </form>
          </div>
        ) : vaultSection === 'apis' ? (
          <form onSubmit={handleSaveVaultApis} className="space-y-6">
            {/* Multi-Gateway No-KYC + Deferred Secrets Banner */}
            <div className="p-4 rounded-2xl bg-gradient-to-r from-emerald-950/60 via-slate-950 to-cyan-950/50 border border-emerald-500/40 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs">
              <div className="space-y-1">
                <div className="font-bold text-emerald-300 flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 shrink-0" />
                  <span>12 Pasarelas USDT No-KYC + Multi-Cuentas · Secrets Opcionales (Ponlos Después)</span>
                </div>
                <p className="text-[11px] text-slate-300 leading-relaxed">
                  Activa las <strong>12 pasarelas USDT No-KYC</strong> (Cryptomus, OxaPay, Plisio, BTCPay, NOWPayments, CoinGate, CoinPayments, SHKeeper, Blockonomics, MixPay, Paykassa y BitHide) más múltiples cuentas personalizadas de bóveda y deja cualquier API Key o Secret vacío por ahora. Todo se cifra con AES-256-GCM en SQLite.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleEnableAllNoKycAndSave()}
                disabled={isSavingAll}
                className="px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs uppercase tracking-wider shrink-0 transition active:scale-95 disabled:opacity-60"
              >
                {isSavingAll ? 'Guardando...' : 'Activar Todas No-KYC + Guardar Todo'}
              </button>
            </div>

            {vaultFeedback && (
              <div
                className={`p-3.5 rounded-xl border text-xs flex items-center gap-2 ${
                  vaultFeedback.ok
                    ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-200'
                    : 'bg-amber-950/50 border-amber-500/40 text-amber-200'
                }`}
              >
                {vaultFeedback.ok ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
                )}
                <span>{vaultFeedback.message}</span>
              </div>
            )}

            {/* 0. PayPal Business REST API (Checkout Orders v2 + Payouts Directos) */}
            <div className="p-5 rounded-2xl bg-slate-950/85 border border-blue-500/35 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800">
                <div className="flex items-center gap-2">
                  <CreditCard className="w-4 h-4 text-blue-400" />
                  <h3 className="text-sm font-bold text-slate-100">
                    PayPal REST API Oficial (Recargas Checkout v2 + Pagos de Retiros Payouts v1)
                  </h3>
                  <span
                    className={`text-[10px] font-bold px-2 py-0.5 rounded border ${
                      vaultApiFlags.paypal
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                        : 'bg-slate-900 text-slate-400 border-slate-700'
                    }`}
                  >
                    {vaultApiFlags.paypal ? 'CONECTADA' : 'Pendiente Client ID/Secret'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setVaultApis(v => ({ ...v, paypal: { ...v.paypal, enabled: !v.paypal.enabled } }))
                    }
                    className={`px-3 py-1 rounded-lg text-[11px] font-black border ${
                      vaultApis.paypal.enabled
                        ? 'bg-blue-500 text-slate-950 border-blue-400'
                        : 'bg-slate-900 text-slate-400 border-slate-700'
                    }`}
                  >
                    {vaultApis.paypal.enabled ? 'ACTIVO' : 'INACTIVO'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleTestGatewayApi('paypal')}
                    disabled={testingGateway === 'paypal'}
                    className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-blue-300 text-[11px] font-bold border border-slate-700"
                  >
                    {testingGateway === 'paypal' ? 'Probando OAuth...' : 'Probar OAuth PayPal'}
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">Entorno PayPal</label>
                  <select
                    value={vaultApis.paypal.environment}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        paypal: { ...v.paypal, environment: e.target.value === 'live' ? 'live' : 'sandbox' }
                      }))
                    }
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-bold"
                  >
                    <option value="sandbox">Sandbox (Pruebas Ngrok / Local)</option>
                    <option value="live">Live (Producción Real)</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">PayPal Client ID</label>
                  <input
                    type="text"
                    value={vaultApis.paypal.clientId}
                    onChange={e =>
                      setVaultApis(v => ({ ...v, paypal: { ...v.paypal, clientId: e.target.value } }))
                    }
                    placeholder="AZDxjDScFpQtjWTOUtWK..."
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono focus:outline-none focus:border-blue-400"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">PayPal Client Secret (Cifrado)</label>
                  <input
                    type="password"
                    value={vaultApis.paypal.clientSecret}
                    onChange={e =>
                      setVaultApis(v => ({ ...v, paypal: { ...v.paypal, clientSecret: e.target.value } }))
                    }
                    placeholder="Pega tu Client Secret de PayPal..."
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono focus:outline-none focus:border-blue-400"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">PayPal Webhook ID (Opcional Ngrok)</label>
                  <input
                    type="password"
                    value={vaultApis.paypal.webhookId}
                    onChange={e =>
                      setVaultApis(v => ({ ...v, paypal: { ...v.paypal, webhookId: e.target.value } }))
                    }
                    placeholder="Ej. 8PT597110X687430L..."
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono focus:outline-none focus:border-blue-400"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">Correo PayPal Merchant / Bóveda</label>
                  <input
                    type="email"
                    value={vaultApis.paypal.merchantEmail}
                    onChange={e =>
                      setVaultApis(v => ({ ...v, paypal: { ...v.paypal, merchantEmail: e.target.value } }))
                    }
                    placeholder="cobros@tuempresa.com"
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono focus:outline-none focus:border-blue-400"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">URL Webhook para PayPal Developer (Ngrok)</label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      readOnly
                      value={`${typeof window !== 'undefined' ? window.location.origin : ''}/api/webhooks/paypal`}
                      className="flex-1 px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-800 text-cyan-300 font-mono text-[11px]"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const url = `${window.location.origin}/api/webhooks/paypal`;
                        void navigator.clipboard?.writeText(url);
                        setCopiedPaypalWebhook(true);
                        setTimeout(() => setCopiedPaypalWebhook(false), 2000);
                      }}
                      className="px-2.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-bold"
                    >
                      {copiedPaypalWebhook ? 'Copiado' : 'Copiar'}
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* 1. BTCPay Server */}
            <div className="p-5 rounded-2xl bg-slate-950/80 border border-emerald-500/30 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800">
                <div className="flex items-center gap-2">
                  <Server className="w-4 h-4 text-emerald-400" />
                  <h3 className="text-sm font-bold text-slate-100">BTCPay Server (VPS Debian 13 — 0% Comisión, Sin KYC)</h3>
                  <span
                    className={`text-[10px] font-bold px-2 py-0.5 rounded border ${
                      vaultApiFlags.btcpay
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                        : 'bg-slate-900 text-slate-400 border-slate-700'
                    }`}
                  >
                    {vaultApiFlags.btcpay ? 'CONFIGURADA' : 'Pendiente'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setVaultApis(v => ({ ...v, btcpay: { ...v.btcpay, enabled: !v.btcpay.enabled } }))
                    }
                    className={`px-3 py-1 rounded-lg text-[11px] font-black border ${
                      vaultApis.btcpay.enabled
                        ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                        : 'bg-slate-900 text-slate-400 border-slate-700'
                    }`}
                  >
                    {vaultApis.btcpay.enabled ? 'ACTIVO' : 'INACTIVO'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleTestGatewayApi('btcpay')}
                    disabled={testingGateway === 'btcpay'}
                    className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 text-[11px] font-bold border border-slate-700"
                  >
                    {testingGateway === 'btcpay' ? 'Probando...' : 'Probar Conexión'}
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">URL de tu BTCPay Server</label>
                  <input
                    type="url"
                    value={vaultApis.btcpay.serverUrl}
                    onChange={e =>
                      setVaultApis(v => ({ ...v, btcpay: { ...v.btcpay, serverUrl: e.target.value } }))
                    }
                    placeholder="https://btcpay.tudominio.com"
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono focus:outline-none focus:border-emerald-400"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">Store ID (BTCPay Greenfield)</label>
                  <input
                    type="text"
                    value={vaultApis.btcpay.storeId}
                    onChange={e =>
                      setVaultApis(v => ({ ...v, btcpay: { ...v.btcpay, storeId: e.target.value } }))
                    }
                    placeholder="Ej. 8xK9p..."
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono focus:outline-none focus:border-emerald-400"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">API Key Greenfield (Permiso Crear Facturas)</label>
                  <input
                    type="password"
                    value={vaultApis.btcpay.apiKey}
                    onChange={e =>
                      setVaultApis(v => ({ ...v, btcpay: { ...v.btcpay, apiKey: e.target.value } }))
                    }
                    placeholder="Pega tu API Key de BTCPay..."
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono focus:outline-none focus:border-emerald-400"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">Webhook Secret (Opcional IPN)</label>
                  <input
                    type="password"
                    value={vaultApis.btcpay.webhookSecret}
                    onChange={e =>
                      setVaultApis(v => ({ ...v, btcpay: { ...v.btcpay, webhookSecret: e.target.value } }))
                    }
                    placeholder="Secreto Webhook BTCPay..."
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono focus:outline-none focus:border-emerald-400"
                  />
                </div>
              </div>
            </div>

            {/* 2. NOWPayments & CoinGate */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="p-5 rounded-2xl bg-slate-950/80 border border-cyan-500/30 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800">
                  <div className="flex items-center gap-2">
                    <Zap className="w-4 h-4 text-cyan-400" />
                    <h3 className="text-sm font-bold text-slate-100">NOWPayments (Crypto & Fiat-to-Crypto)</h3>
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded border ${
                        vaultApiFlags.nowpayments
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                          : 'bg-slate-900 text-slate-400 border-slate-700'
                      }`}
                    >
                      {vaultApiFlags.nowpayments ? 'CONFIGURADA' : 'Pendiente'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setVaultApis(v => ({
                          ...v,
                          nowpayments: { ...v.nowpayments, enabled: !v.nowpayments.enabled }
                        }))
                      }
                      className={`px-2.5 py-1 rounded-lg text-[10px] font-black border ${
                        vaultApis.nowpayments.enabled
                          ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                          : 'bg-slate-900 text-slate-400 border-slate-700'
                      }`}
                    >
                      {vaultApis.nowpayments.enabled ? 'ON' : 'OFF'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleTestGatewayApi('nowpayments')}
                      disabled={testingGateway === 'nowpayments'}
                      className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 text-[10px] font-bold border border-slate-700"
                    >
                      {testingGateway === 'nowpayments' ? '...' : 'Probar'}
                    </button>
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">API Key NOWPayments</label>
                  <input
                    type="password"
                    value={vaultApis.nowpayments.apiKey}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        nowpayments: { ...v.nowpayments, apiKey: e.target.value }
                      }))
                    }
                    placeholder="Pega tu x-api-key de NOWPayments..."
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono focus:outline-none focus:border-cyan-400"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="text-slate-300 font-medium">IPN Secret</label>
                    <input
                      type="password"
                      value={vaultApis.nowpayments.ipnSecret}
                      onChange={e =>
                        setVaultApis(v => ({
                          ...v,
                          nowpayments: { ...v.nowpayments, ipnSecret: e.target.value }
                        }))
                      }
                      placeholder="IPN Secret..."
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono focus:outline-none focus:border-cyan-400"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-slate-300 font-medium">Modo Entorno</label>
                    <select
                      value={vaultApis.nowpayments.sandbox ? 'sandbox' : 'live'}
                      onChange={e =>
                        setVaultApis(v => ({
                          ...v,
                          nowpayments: { ...v.nowpayments, sandbox: e.target.value === 'sandbox' }
                        }))
                      }
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-bold"
                    >
                      <option value="sandbox">Sandbox (Pruebas VM)</option>
                      <option value="live">Producción (Live)</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="p-5 rounded-2xl bg-slate-950/80 border border-indigo-500/30 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800">
                  <div className="flex items-center gap-2">
                    <Coins className="w-4 h-4 text-indigo-400" />
                    <h3 className="text-sm font-bold text-slate-100">CoinGate (Crypto Checkout Directo)</h3>
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded border ${
                        vaultApiFlags.coingate
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                          : 'bg-slate-900 text-slate-400 border-slate-700'
                      }`}
                    >
                      {vaultApiFlags.coingate ? 'CONFIGURADA' : 'Pendiente'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setVaultApis(v => ({
                          ...v,
                          coingate: { ...v.coingate, enabled: !v.coingate.enabled }
                        }))
                      }
                      className={`px-2.5 py-1 rounded-lg text-[10px] font-black border ${
                        vaultApis.coingate.enabled
                          ? 'bg-indigo-500 text-white border-indigo-400'
                          : 'bg-slate-900 text-slate-400 border-slate-700'
                      }`}
                    >
                      {vaultApis.coingate.enabled ? 'ON' : 'OFF'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleTestGatewayApi('coingate')}
                      disabled={testingGateway === 'coingate'}
                      className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-indigo-300 text-[10px] font-bold border border-slate-700"
                    >
                      {testingGateway === 'coingate' ? '...' : 'Probar'}
                    </button>
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">API Auth Token CoinGate</label>
                  <input
                    type="password"
                    value={vaultApis.coingate.apiToken}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        coingate: { ...v.coingate, apiToken: e.target.value }
                      }))
                    }
                    placeholder="Pega tu CoinGate API Token..."
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono focus:outline-none focus:border-indigo-400"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">Entorno CoinGate</label>
                  <select
                    value={vaultApis.coingate.environment}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        coingate: {
                          ...v.coingate,
                          environment: e.target.value === 'live' ? 'live' : 'sandbox'
                        }
                      }))
                    }
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-bold"
                  >
                    <option value="sandbox">Sandbox (api-sandbox.coingate.com)</option>
                    <option value="live">Producción (api.coingate.com)</option>
                  </select>
                </div>
              </div>
            </div>

            {/* 2B. Pasarelas Crypto No-KYC Adicionales: Cryptomus, OxaPay y Plisio */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {/* Cryptomus */}
              <div className="p-5 rounded-2xl bg-slate-950/85 border border-emerald-500/35 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-400" />
                    <h3 className="text-sm font-bold text-slate-100">Cryptomus (Sin KYC)</h3>
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded border ${
                        vaultApiFlags.cryptomus
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                          : vaultApis.cryptomus?.enabled
                          ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                          : 'bg-slate-900 text-slate-400 border-slate-700'
                      }`}
                    >
                      {vaultApiFlags.cryptomus
                        ? 'LIVE'
                        : vaultApis.cryptomus?.enabled
                        ? 'Secret pendiente'
                        : 'OFF'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setVaultApis(v => ({
                          ...v,
                          cryptomus: { ...v.cryptomus, enabled: !v.cryptomus?.enabled }
                        }))
                      }
                      className={`px-2.5 py-1 rounded-lg text-[10px] font-black border ${
                        vaultApis.cryptomus?.enabled
                          ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                          : 'bg-slate-900 text-slate-400 border-slate-700'
                      }`}
                    >
                      {vaultApis.cryptomus?.enabled ? 'ON' : 'OFF'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleTestGatewayApi('cryptomus')}
                      disabled={testingGateway === 'cryptomus'}
                      className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-emerald-300 text-[10px] font-bold border border-slate-700"
                    >
                      {testingGateway === 'cryptomus' ? '...' : 'Probar'}
                    </button>
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">Merchant UUID (Opcional ahora)</label>
                  <input
                    type="text"
                    value={vaultApis.cryptomus?.merchantId || ''}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        cryptomus: { ...v.cryptomus, merchantId: e.target.value }
                      }))
                    }
                    placeholder="Se completa después..."
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono focus:outline-none focus:border-emerald-400"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">Payment API Secret (Poner después)</label>
                  <input
                    type="password"
                    value={vaultApis.cryptomus?.paymentApiKey || ''}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        cryptomus: { ...v.cryptomus, paymentApiKey: e.target.value }
                      }))
                    }
                    placeholder="Dejar vacío hasta tener el Secret..."
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono focus:outline-none focus:border-emerald-400"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">Payout Secret Key (Opcional retiros)</label>
                  <input
                    type="password"
                    value={vaultApis.cryptomus?.payoutApiKey || ''}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        cryptomus: { ...v.cryptomus, payoutApiKey: e.target.value }
                      }))
                    }
                    placeholder="Secret de retiros (opcional)..."
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono focus:outline-none focus:border-emerald-400"
                  />
                </div>
              </div>

              {/* OxaPay */}
              <div className="p-5 rounded-2xl bg-slate-950/85 border border-teal-500/35 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800">
                  <div className="flex items-center gap-2">
                    <Zap className="w-4 h-4 text-teal-400" />
                    <h3 className="text-sm font-bold text-slate-100">OxaPay (Sin KYC)</h3>
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded border ${
                        vaultApiFlags.oxapay
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                          : vaultApis.oxapay?.enabled
                          ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                          : 'bg-slate-900 text-slate-400 border-slate-700'
                      }`}
                    >
                      {vaultApiFlags.oxapay
                        ? 'LIVE'
                        : vaultApis.oxapay?.enabled
                        ? 'Secret pendiente'
                        : 'OFF'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setVaultApis(v => ({
                          ...v,
                          oxapay: { ...v.oxapay, enabled: !v.oxapay?.enabled }
                        }))
                      }
                      className={`px-2.5 py-1 rounded-lg text-[10px] font-black border ${
                        vaultApis.oxapay?.enabled
                          ? 'bg-teal-500 text-slate-950 border-teal-400'
                          : 'bg-slate-900 text-slate-400 border-slate-700'
                      }`}
                    >
                      {vaultApis.oxapay?.enabled ? 'ON' : 'OFF'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleTestGatewayApi('oxapay')}
                      disabled={testingGateway === 'oxapay'}
                      className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-teal-300 text-[10px] font-bold border border-slate-700"
                    >
                      {testingGateway === 'oxapay' ? '...' : 'Probar'}
                    </button>
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">Merchant API Key (Poner después)</label>
                  <input
                    type="password"
                    value={vaultApis.oxapay?.merchantApiKey || ''}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        oxapay: { ...v.oxapay, merchantApiKey: e.target.value }
                      }))
                    }
                    placeholder="Dejar vacío hasta configurar Secret..."
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono focus:outline-none focus:border-teal-400"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">Payout API Secret (Opcional)</label>
                  <input
                    type="password"
                    value={vaultApis.oxapay?.payoutApiKey || ''}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        oxapay: { ...v.oxapay, payoutApiKey: e.target.value }
                      }))
                    }
                    placeholder="Secret Payout OxaPay (opcional)..."
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono focus:outline-none focus:border-teal-400"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">Entorno OxaPay</label>
                  <select
                    value={vaultApis.oxapay?.sandbox ? 'sandbox' : 'live'}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        oxapay: { ...v.oxapay, sandbox: e.target.value === 'sandbox' }
                      }))
                    }
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-bold"
                  >
                    <option value="sandbox">Sandbox / Espera de Secret</option>
                    <option value="live">Producción Directa</option>
                  </select>
                </div>
              </div>

              {/* Plisio */}
              <div className="p-5 rounded-2xl bg-slate-950/85 border border-sky-500/35 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800">
                  <div className="flex items-center gap-2">
                    <Coins className="w-4 h-4 text-sky-400" />
                    <h3 className="text-sm font-bold text-slate-100">Plisio (Sin KYC)</h3>
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded border ${
                        vaultApiFlags.plisio
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                          : vaultApis.plisio?.enabled
                          ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                          : 'bg-slate-900 text-slate-400 border-slate-700'
                      }`}
                    >
                      {vaultApiFlags.plisio
                        ? 'LIVE'
                        : vaultApis.plisio?.enabled
                        ? 'Secret pendiente'
                        : 'OFF'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setVaultApis(v => ({
                          ...v,
                          plisio: { ...v.plisio, enabled: !v.plisio?.enabled }
                        }))
                      }
                      className={`px-2.5 py-1 rounded-lg text-[10px] font-black border ${
                        vaultApis.plisio?.enabled
                          ? 'bg-sky-500 text-slate-950 border-sky-400'
                          : 'bg-slate-900 text-slate-400 border-slate-700'
                      }`}
                    >
                      {vaultApis.plisio?.enabled ? 'ON' : 'OFF'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleTestGatewayApi('plisio')}
                      disabled={testingGateway === 'plisio'}
                      className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-sky-300 text-[10px] font-bold border border-slate-700"
                    >
                      {testingGateway === 'plisio' ? '...' : 'Probar'}
                    </button>
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">Plisio Secret Key (Poner después)</label>
                  <input
                    type="password"
                    value={vaultApis.plisio?.secretKey || ''}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        plisio: { ...v.plisio, secretKey: e.target.value }
                      }))
                    }
                    placeholder="Dejar vacío hasta tener Secret Key..."
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono focus:outline-none focus:border-sky-400"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">Entorno Plisio</label>
                  <select
                    value={vaultApis.plisio?.sandbox ? 'sandbox' : 'live'}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        plisio: { ...v.plisio, sandbox: e.target.value === 'sandbox' }
                      }))
                    }
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-bold"
                  >
                    <option value="sandbox">Modo Prueba / Secret Pendiente</option>
                    <option value="live">Producción Live</option>
                  </select>
                </div>
                <p className="text-[10px] text-slate-400 leading-relaxed">
                  Soporta USDT TRC-20/BEP-20, BTC, LTC y Monero (XMR) directo sin KYC del comprador.
                </p>
              </div>
            </div>

            {/* 2B. 6 Additional No-KYC USDT Gateways */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {/* CoinPayments */}
              <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-3 text-xs">
                <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-800">
                  <div className="flex items-center gap-1.5">
                    <span className="font-bold text-slate-100">7. CoinPayments No-KYC</span>
                    <span className={`text-[10px] px-1.5 py-0.5 rounded border ${vaultApiFlags.coinpayments ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40' : 'bg-slate-900 text-slate-400 border-slate-700'}`}>
                      {vaultApiFlags.coinpayments ? 'OK' : 'Secret opcional'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setVaultApis(v => ({ ...v, coinpayments: { ...v.coinpayments, enabled: !v.coinpayments?.enabled } }))}
                      className={`px-2 py-0.5 rounded text-[10px] font-black border ${vaultApis.coinpayments?.enabled ? 'bg-emerald-500 text-slate-950 border-emerald-400' : 'bg-slate-900 text-slate-400 border-slate-700'}`}
                    >
                      {vaultApis.coinpayments?.enabled ? 'ON' : 'OFF'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleTestGatewayApi('coinpayments')}
                      disabled={testingGateway === 'coinpayments'}
                      className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-cyan-300 text-[10px] font-bold"
                    >
                      {testingGateway === 'coinpayments' ? '...' : 'Probar'}
                    </button>
                  </div>
                </div>
                <input
                  type="text"
                  value={vaultApis.coinpayments?.publicKey || ''}
                  onChange={e => setVaultApis(v => ({ ...v, coinpayments: { ...v.coinpayments, publicKey: e.target.value } }))}
                  placeholder="Public Key (opcional)"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono"
                />
                <input
                  type="password"
                  value={vaultApis.coinpayments?.privateKey || ''}
                  onChange={e => setVaultApis(v => ({ ...v, coinpayments: { ...v.coinpayments, privateKey: e.target.value } }))}
                  placeholder="Private Key (ponlo después)"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono"
                />
                <input
                  type="password"
                  value={vaultApis.coinpayments?.ipnSecret || ''}
                  onChange={e => setVaultApis(v => ({ ...v, coinpayments: { ...v.coinpayments, ipnSecret: e.target.value } }))}
                  placeholder="IPN Secret (opcional)"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono"
                />
              </div>

              {/* SHKeeper */}
              <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-3 text-xs">
                <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-800">
                  <div className="flex items-center gap-1.5">
                    <span className="font-bold text-slate-100">8. SHKeeper (Self-Hosted 0%)</span>
                    <span className={`text-[10px] px-1.5 py-0.5 rounded border ${vaultApiFlags.shkeeper ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40' : 'bg-slate-900 text-slate-400 border-slate-700'}`}>
                      {vaultApiFlags.shkeeper ? 'OK' : 'Secret opcional'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setVaultApis(v => ({ ...v, shkeeper: { ...v.shkeeper, enabled: !v.shkeeper?.enabled } }))}
                      className={`px-2 py-0.5 rounded text-[10px] font-black border ${vaultApis.shkeeper?.enabled ? 'bg-emerald-500 text-slate-950 border-emerald-400' : 'bg-slate-900 text-slate-400 border-slate-700'}`}
                    >
                      {vaultApis.shkeeper?.enabled ? 'ON' : 'OFF'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleTestGatewayApi('shkeeper')}
                      disabled={testingGateway === 'shkeeper'}
                      className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-cyan-300 text-[10px] font-bold"
                    >
                      {testingGateway === 'shkeeper' ? '...' : 'Probar'}
                    </button>
                  </div>
                </div>
                <input
                  type="url"
                  value={vaultApis.shkeeper?.serverUrl || ''}
                  onChange={e => setVaultApis(v => ({ ...v, shkeeper: { ...v.shkeeper, serverUrl: e.target.value } }))}
                  placeholder="https://shkeeper.bingo3030.com"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono"
                />
                <input
                  type="password"
                  value={vaultApis.shkeeper?.apiKey || ''}
                  onChange={e => setVaultApis(v => ({ ...v, shkeeper: { ...v.shkeeper, apiKey: e.target.value } }))}
                  placeholder="API Key SHKeeper (ponlo después)"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono"
                />
                <input
                  type="text"
                  value={vaultApis.shkeeper?.payoutAddress || ''}
                  onChange={e => setVaultApis(v => ({ ...v, shkeeper: { ...v.shkeeper, payoutAddress: e.target.value } }))}
                  placeholder="Wallet USDT de liquidación"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono"
                />
              </div>

              {/* Blockonomics */}
              <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-3 text-xs">
                <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-800">
                  <div className="flex items-center gap-1.5">
                    <span className="font-bold text-slate-100">9. Blockonomics Direct</span>
                    <span className={`text-[10px] px-1.5 py-0.5 rounded border ${vaultApiFlags.blockonomics ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40' : 'bg-slate-900 text-slate-400 border-slate-700'}`}>
                      {vaultApiFlags.blockonomics ? 'OK' : 'Secret opcional'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setVaultApis(v => ({ ...v, blockonomics: { ...v.blockonomics, enabled: !v.blockonomics?.enabled } }))}
                      className={`px-2 py-0.5 rounded text-[10px] font-black border ${vaultApis.blockonomics?.enabled ? 'bg-emerald-500 text-slate-950 border-emerald-400' : 'bg-slate-900 text-slate-400 border-slate-700'}`}
                    >
                      {vaultApis.blockonomics?.enabled ? 'ON' : 'OFF'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleTestGatewayApi('blockonomics')}
                      disabled={testingGateway === 'blockonomics'}
                      className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-cyan-300 text-[10px] font-bold"
                    >
                      {testingGateway === 'blockonomics' ? '...' : 'Probar'}
                    </button>
                  </div>
                </div>
                <input
                  type="password"
                  value={vaultApis.blockonomics?.apiKey || ''}
                  onChange={e => setVaultApis(v => ({ ...v, blockonomics: { ...v.blockonomics, apiKey: e.target.value } }))}
                  placeholder="API Key Blockonomics (ponlo después)"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono"
                />
                <input
                  type="text"
                  value={vaultApis.blockonomics?.xpubOrAddress || ''}
                  onChange={e => setVaultApis(v => ({ ...v, blockonomics: { ...v.blockonomics, xpubOrAddress: e.target.value } }))}
                  placeholder="xPub / Dirección USDT/BTC Bóveda"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono"
                />
              </div>

              {/* MixPay */}
              <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-3 text-xs">
                <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-800">
                  <div className="flex items-center gap-1.5">
                    <span className="font-bold text-slate-100">10. MixPay Multi-Chain USDT</span>
                    <span className={`text-[10px] px-1.5 py-0.5 rounded border ${vaultApiFlags.mixpay ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40' : 'bg-slate-900 text-slate-400 border-slate-700'}`}>
                      {vaultApiFlags.mixpay ? 'OK' : 'Secret opcional'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setVaultApis(v => ({ ...v, mixpay: { ...v.mixpay, enabled: !v.mixpay?.enabled } }))}
                      className={`px-2 py-0.5 rounded text-[10px] font-black border ${vaultApis.mixpay?.enabled ? 'bg-emerald-500 text-slate-950 border-emerald-400' : 'bg-slate-900 text-slate-400 border-slate-700'}`}
                    >
                      {vaultApis.mixpay?.enabled ? 'ON' : 'OFF'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleTestGatewayApi('mixpay')}
                      disabled={testingGateway === 'mixpay'}
                      className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-cyan-300 text-[10px] font-bold"
                    >
                      {testingGateway === 'mixpay' ? '...' : 'Probar'}
                    </button>
                  </div>
                </div>
                <input
                  type="text"
                  value={vaultApis.mixpay?.clientId || ''}
                  onChange={e => setVaultApis(v => ({ ...v, mixpay: { ...v.mixpay, clientId: e.target.value } }))}
                  placeholder="Client / Payee UUID (opcional)"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono"
                />
                <input
                  type="password"
                  value={vaultApis.mixpay?.clientSecret || ''}
                  onChange={e => setVaultApis(v => ({ ...v, mixpay: { ...v.mixpay, clientSecret: e.target.value } }))}
                  placeholder="Client Secret (ponlo después)"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono"
                />
                <input
                  type="text"
                  value={vaultApis.mixpay?.settlementAsset || 'USDT'}
                  onChange={e => setVaultApis(v => ({ ...v, mixpay: { ...v.mixpay, settlementAsset: e.target.value } }))}
                  placeholder="Asset liquidación (USDT)"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono"
                />
              </div>

              {/* Paykassa */}
              <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-3 text-xs">
                <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-800">
                  <div className="flex items-center gap-1.5">
                    <span className="font-bold text-slate-100">11. Paykassa USDT SCI/API</span>
                    <span className={`text-[10px] px-1.5 py-0.5 rounded border ${vaultApiFlags.paykassa ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40' : 'bg-slate-900 text-slate-400 border-slate-700'}`}>
                      {vaultApiFlags.paykassa ? 'OK' : 'Secret opcional'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setVaultApis(v => ({ ...v, paykassa: { ...v.paykassa, enabled: !v.paykassa?.enabled } }))}
                      className={`px-2 py-0.5 rounded text-[10px] font-black border ${vaultApis.paykassa?.enabled ? 'bg-emerald-500 text-slate-950 border-emerald-400' : 'bg-slate-900 text-slate-400 border-slate-700'}`}
                    >
                      {vaultApis.paykassa?.enabled ? 'ON' : 'OFF'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleTestGatewayApi('paykassa')}
                      disabled={testingGateway === 'paykassa'}
                      className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-cyan-300 text-[10px] font-bold"
                    >
                      {testingGateway === 'paykassa' ? '...' : 'Probar'}
                    </button>
                  </div>
                </div>
                <input
                  type="text"
                  value={vaultApis.paykassa?.shopId || ''}
                  onChange={e => setVaultApis(v => ({ ...v, paykassa: { ...v.paykassa, shopId: e.target.value } }))}
                  placeholder="Shop ID / API ID (opcional)"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono"
                />
                <input
                  type="password"
                  value={vaultApis.paykassa?.shopPassword || ''}
                  onChange={e => setVaultApis(v => ({ ...v, paykassa: { ...v.paykassa, shopPassword: e.target.value } }))}
                  placeholder="Shop Secret (ponlo después)"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono"
                />
                <input
                  type="password"
                  value={vaultApis.paykassa?.apiPassword || ''}
                  onChange={e => setVaultApis(v => ({ ...v, paykassa: { ...v.paykassa, apiPassword: e.target.value } }))}
                  placeholder="API Payout Password (opcional)"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono"
                />
              </div>

              {/* BitHide */}
              <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-3 text-xs">
                <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-800">
                  <div className="flex items-center gap-1.5">
                    <span className="font-bold text-slate-100">12. BitHide Dark-Vault USDT</span>
                    <span className={`text-[10px] px-1.5 py-0.5 rounded border ${vaultApiFlags.bithide ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40' : 'bg-slate-900 text-slate-400 border-slate-700'}`}>
                      {vaultApiFlags.bithide ? 'OK' : 'Secret opcional'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setVaultApis(v => ({ ...v, bithide: { ...v.bithide, enabled: !v.bithide?.enabled } }))}
                      className={`px-2 py-0.5 rounded text-[10px] font-black border ${vaultApis.bithide?.enabled ? 'bg-emerald-500 text-slate-950 border-emerald-400' : 'bg-slate-900 text-slate-400 border-slate-700'}`}
                    >
                      {vaultApis.bithide?.enabled ? 'ON' : 'OFF'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleTestGatewayApi('bithide')}
                      disabled={testingGateway === 'bithide'}
                      className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-cyan-300 text-[10px] font-bold"
                    >
                      {testingGateway === 'bithide' ? '...' : 'Probar'}
                    </button>
                  </div>
                </div>
                <input
                  type="url"
                  value={vaultApis.bithide?.serverUrl || ''}
                  onChange={e => setVaultApis(v => ({ ...v, bithide: { ...v.bithide, serverUrl: e.target.value } }))}
                  placeholder="https://bithide-node.local:8443"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono"
                />
                <input
                  type="password"
                  value={vaultApis.bithide?.apiKey || ''}
                  onChange={e => setVaultApis(v => ({ ...v, bithide: { ...v.bithide, apiKey: e.target.value } }))}
                  placeholder="API Key BitHide (ponlo después)"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono"
                />
                <input
                  type="text"
                  value={vaultApis.bithide?.initiatorWallet || ''}
                  onChange={e => setVaultApis(v => ({ ...v, bithide: { ...v.bithide, initiatorWallet: e.target.value } }))}
                  placeholder="Wallet Initiator USDT"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono"
                />
              </div>
            </div>

            {/* 2C. Multi-Account No-KYC USDT Processor Vault */}
            <div className="p-5 rounded-2xl bg-slate-950/90 border border-cyan-500/35 space-y-4 text-xs">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-slate-800">
                <div>
                  <h3 className="text-sm font-bold text-cyan-300 flex items-center gap-2">
                    <Wallet className="w-4 h-4" />
                    Múltiples Cuentas USDT No-KYC de Bóveda ({(vaultApis.noKycAccounts || []).length})
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    Registra cuentas adicionales por pasarela (ej. Cryptomus Cuenta #2 TRC-20, OxaPay Backup BEP-20, SHKeeper TON). Si aún no tienes API Key o Secret, déjalos vacíos y presiona GUARDA TODO.
                  </p>
                </div>
              </div>

              {(vaultApis.noKycAccounts || []).length > 0 && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {(vaultApis.noKycAccounts || []).map(acc => (
                    <div
                      key={acc.id}
                      className="p-3 rounded-xl bg-slate-900/90 border border-slate-800 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-slate-100 truncate">{acc.accountLabel}</span>
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-cyan-950 text-cyan-300 border border-cyan-500/30">
                            {acc.gateway} · {acc.usdtNetwork}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 font-mono truncate">
                          {acc.merchantOrWalletId || 'Wallet/Merchant pendiente'} · {acc.secretKey ? 'Secret guardado' : 'Secret pendiente'}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleToggleNoKycAccount(acc.id)}
                          className={`px-2 py-1 rounded text-[10px] font-black border ${
                            acc.enabled
                              ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                              : 'bg-slate-800 text-slate-400 border-slate-700'
                          }`}
                        >
                          {acc.enabled ? 'ON' : 'OFF'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveNoKycAccount(acc.id)}
                          className="p-1.5 rounded bg-rose-950/60 hover:bg-rose-900 text-rose-300 border border-rose-500/30"
                          title="Eliminar cuenta"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 pt-2 border-t border-slate-800/80">
                <select
                  value={newAccGateway}
                  onChange={e => setNewAccGateway(e.target.value as NoKycUsdtGatewayId)}
                  className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-bold"
                >
                  <option value="CRYPTOMUS">Cryptomus</option>
                  <option value="OXAPAY">OxaPay</option>
                  <option value="PLISIO">Plisio</option>
                  <option value="BTCPAY_SERVER">BTCPay Server</option>
                  <option value="NOWPAYMENTS">NOWPayments</option>
                  <option value="COINGATE">CoinGate</option>
                  <option value="COINPAYMENTS">CoinPayments</option>
                  <option value="SHKEEPER">SHKeeper</option>
                  <option value="BLOCKONOMICS">Blockonomics</option>
                  <option value="MIXPAY">MixPay</option>
                  <option value="PAYKASSA">Paykassa</option>
                  <option value="BITHIDE">BitHide</option>
                </select>
                <select
                  value={newAccNetwork}
                  onChange={e => setNewAccNetwork(e.target.value as UsdtNetwork)}
                  className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-bold"
                >
                  <option value="TRC20">USDT TRC-20</option>
                  <option value="ERC20">USDT ERC-20</option>
                  <option value="BEP20">USDT BEP-20</option>
                  <option value="POLYGON">USDT Polygon</option>
                  <option value="SOL">USDT Solana</option>
                  <option value="TON">USDT TON</option>
                  <option value="ARBITRUM">USDT Arbitrum</option>
                </select>
                <input
                  type="text"
                  value={newAccLabel}
                  onChange={e => setNewAccLabel(e.target.value)}
                  placeholder="Nombre cuenta (ej. Cryptomus Bóveda #2)"
                  className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100"
                />
                <input
                  type="text"
                  value={newAccMerchantOrWallet}
                  onChange={e => setNewAccMerchantOrWallet(e.target.value)}
                  placeholder="Wallet USDT o Merchant ID"
                  className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono"
                />
                <input
                  type="password"
                  value={newAccApiKey}
                  onChange={e => setNewAccApiKey(e.target.value)}
                  placeholder="API Key (opcional / después)"
                  className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono"
                />
                <div className="flex gap-2">
                  <input
                    type="password"
                    value={newAccSecretKey}
                    onChange={e => setNewAccSecretKey(e.target.value)}
                    placeholder="Secret Key (opcional)"
                    className="flex-1 px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono min-w-0"
                  />
                  <button
                    type="button"
                    onClick={handleAddNoKycAccount}
                    className="px-3 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-black flex items-center gap-1 shrink-0"
                  >
                    <PlusCircle className="w-3.5 h-3.5" />
                    <span>Agregar</span>
                  </button>
                </div>
              </div>
            </div>

            {/* 3. Card -> Crypto On-Ramps */}
            <div className="p-5 rounded-2xl bg-slate-950/80 border border-amber-500/30 space-y-4 text-xs">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-slate-800">
                <div>
                  <h3 className="text-sm font-bold text-amber-300 flex items-center gap-2">
                    <CreditCard className="w-4 h-4" />
                    On-Ramps Tarjeta Débito/Crédito (Visa / Mastercard → Liquidación USDT/BTC)
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    El cliente paga con tarjeta Visa/MC y el procesador liquida automáticamente en USDT TRC-20/ERC-20 o BTC sin reservas congeladas.
                  </p>
                </div>
                <select
                  value={vaultApis.onramps.activeProvider}
                  onChange={e =>
                    setVaultApis(v => ({
                      ...v,
                      onramps: { ...v.onramps, activeProvider: e.target.value as OnRampProvider }
                    }))
                  }
                  className="px-3 py-2 rounded-xl bg-slate-900 border border-amber-500/40 text-amber-300 font-bold"
                >
                  <option value="NOWPAYMENTS_FIAT">NOWPayments Fiat-to-Crypto</option>
                  <option value="MOONPAY">MoonPay (HMAC Firmado)</option>
                  <option value="TRANSAK">Transak Widget</option>
                  <option value="BANXA">Banxa On-Ramp</option>
                </select>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 space-y-2">
                  <div className="font-bold text-slate-100 flex items-center justify-between">
                    <span>MoonPay</span>
                    <span className="text-[10px] text-emerald-400">{vaultApiFlags.moonpay ? 'OK' : 'Opcional'}</span>
                  </div>
                  <input
                    type="text"
                    value={vaultApis.onramps.moonpayPublicKey}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        onramps: { ...v.onramps, moonpayPublicKey: e.target.value }
                      }))
                    }
                    placeholder="MoonPay Public Key (pk_live_...)"
                    className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-100 font-mono text-[11px]"
                  />
                  <input
                    type="password"
                    value={vaultApis.onramps.moonpaySecretKey}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        onramps: { ...v.onramps, moonpaySecretKey: e.target.value }
                      }))
                    }
                    placeholder="MoonPay Secret Key (HMAC)"
                    className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-100 font-mono text-[11px]"
                  />
                </div>

                <div className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 space-y-2">
                  <div className="font-bold text-slate-100 flex items-center justify-between">
                    <span>Transak</span>
                    <span className="text-[10px] text-emerald-400">{vaultApiFlags.transak ? 'OK' : 'Opcional'}</span>
                  </div>
                  <input
                    type="password"
                    value={vaultApis.onramps.transakApiKey}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        onramps: { ...v.onramps, transakApiKey: e.target.value }
                      }))
                    }
                    placeholder="Transak API Key"
                    className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-100 font-mono text-[11px]"
                  />
                  <select
                    value={vaultApis.onramps.transakEnvironment}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        onramps: {
                          ...v.onramps,
                          transakEnvironment: e.target.value === 'PRODUCTION' ? 'PRODUCTION' : 'STAGING'
                        }
                      }))
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-200 text-[11px] font-bold"
                  >
                    <option value="STAGING">STAGING (Pruebas)</option>
                    <option value="PRODUCTION">PRODUCTION (Real)</option>
                  </select>
                </div>

                <div className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 space-y-2">
                  <div className="font-bold text-slate-100 flex items-center justify-between">
                    <span>Banxa</span>
                    <span className="text-[10px] text-emerald-400">{vaultApiFlags.banxa ? 'OK' : 'Opcional'}</span>
                  </div>
                  <input
                    type="text"
                    value={vaultApis.onramps.banxaDomain}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        onramps: { ...v.onramps, banxaDomain: e.target.value }
                      }))
                    }
                    placeholder="Subdominio Banxa (tuapp.banxa.com)"
                    className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-100 font-mono text-[11px]"
                  />
                  <input
                    type="password"
                    value={vaultApis.onramps.banxaApiKey}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        onramps: { ...v.onramps, banxaApiKey: e.target.value }
                      }))
                    }
                    placeholder="Banxa API Key"
                    className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-100 font-mono text-[11px]"
                  />
                </div>
              </div>
            </div>

            {/* 4. Virtual Visa / Mastercard Accounts */}
            <div className="p-5 rounded-2xl bg-slate-950/80 border border-purple-500/30 space-y-4 text-xs">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-slate-800">
                <div>
                  <h3 className="text-sm font-bold text-purple-300 flex items-center gap-2">
                    <CreditCard className="w-4 h-4" />
                    Cuentas & APIs de Tarjetas Virtuales Visa / Mastercard (Off-Ramp)
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    Vincula tus cuentas verificadas de <strong>RedotPay</strong>, <strong>Bybit Card</strong>, <strong>BitPay Card</strong> o{' '}
                    <strong>Wise Business</strong> para disponer del saldo liquidado en USDT/BTC.
                  </p>
                </div>
                <select
                  value={vaultApis.virtualCards.preferredBrand}
                  onChange={e =>
                    setVaultApis(v => ({
                      ...v,
                      virtualCards: { ...v.virtualCards, preferredBrand: e.target.value as VirtualCardBrand }
                    }))
                  }
                  className="px-3 py-2 rounded-xl bg-slate-900 border border-purple-500/40 text-purple-200 font-bold"
                >
                  <option value="REDOTPAY">Preferida: RedotPay Visa</option>
                  <option value="BYBIT">Preferida: Bybit Card Mastercard</option>
                  <option value="BITPAY">Preferida: BitPay Card</option>
                  <option value="WISE">Preferida: Wise Business Visa</option>
                </select>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-100">RedotPay (Tarjeta Virtual Visa)</span>
                    <span className="text-[10px] px-2 py-0.5 rounded bg-slate-950 border border-slate-700 text-emerald-300">
                      {vaultApiFlags.redotpay ? 'Vinculada' : 'Sin configurar'}
                    </span>
                  </div>
                  <input
                    type="text"
                    value={vaultApis.virtualCards.redotpayAccountId}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        virtualCards: { ...v.virtualCards, redotpayAccountId: e.target.value }
                      }))
                    }
                    placeholder="ID Cuenta / Correo RedotPay"
                    className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-100 font-mono text-[11px]"
                  />
                  <input
                    type="text"
                    value={vaultApis.virtualCards.redotpayDepositWallet}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        virtualCards: { ...v.virtualCards, redotpayDepositWallet: e.target.value }
                      }))
                    }
                    placeholder="Wallet de Depósito USDT RedotPay (TRC20/ERC20)"
                    className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-100 font-mono text-[11px]"
                  />
                  <input
                    type="password"
                    value={vaultApis.virtualCards.redotpayApiKey}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        virtualCards: { ...v.virtualCards, redotpayApiKey: e.target.value }
                      }))
                    }
                    placeholder="API Key / Token RedotPay (Opcional)"
                    className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-100 font-mono text-[11px]"
                  />
                </div>

                <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-100">Bybit Card (Virtual Mastercard)</span>
                    <span className="text-[10px] px-2 py-0.5 rounded bg-slate-950 border border-slate-700 text-emerald-300">
                      {vaultApiFlags.bybit ? 'Vinculada' : 'Sin configurar'}
                    </span>
                  </div>
                  <input
                    type="text"
                    value={vaultApis.virtualCards.bybitUid}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        virtualCards: { ...v.virtualCards, bybitUid: e.target.value }
                      }))
                    }
                    placeholder="Bybit UID"
                    className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-100 font-mono text-[11px]"
                  />
                  <input
                    type="text"
                    value={vaultApis.virtualCards.bybitDepositAddress}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        virtualCards: { ...v.virtualCards, bybitDepositAddress: e.target.value }
                      }))
                    }
                    placeholder="Dirección de Depósito USDT Funding Bybit"
                    className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-100 font-mono text-[11px]"
                  />
                  <input
                    type="password"
                    value={vaultApis.virtualCards.bybitApiKey}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        virtualCards: { ...v.virtualCards, bybitApiKey: e.target.value }
                      }))
                    }
                    placeholder="Bybit API Key (Solo lectura / balance)"
                    className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-100 font-mono text-[11px]"
                  />
                </div>

                <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-100">BitPay Card & Merchant</span>
                    <span className="text-[10px] px-2 py-0.5 rounded bg-slate-950 border border-slate-700 text-emerald-300">
                      {vaultApiFlags.bitpay ? 'Vinculada' : 'Sin configurar'}
                    </span>
                  </div>
                  <input
                    type="email"
                    value={vaultApis.virtualCards.bitpayPayoutEmail}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        virtualCards: { ...v.virtualCards, bitpayPayoutEmail: e.target.value }
                      }))
                    }
                    placeholder="Correo de Cuenta BitPay"
                    className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-100 font-mono text-[11px]"
                  />
                  <input
                    type="password"
                    value={vaultApis.virtualCards.bitpayMerchantToken}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        virtualCards: { ...v.virtualCards, bitpayMerchantToken: e.target.value }
                      }))
                    }
                    placeholder="BitPay Merchant Pairing / API Token"
                    className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-100 font-mono text-[11px]"
                  />
                </div>

                <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-100">Wise Business (Tarjeta Virtual Multi-Divisa)</span>
                    <span className="text-[10px] px-2 py-0.5 rounded bg-slate-950 border border-slate-700 text-emerald-300">
                      {vaultApiFlags.wise ? 'Vinculada' : 'Sin configurar'}
                    </span>
                  </div>
                  <input
                    type="email"
                    value={vaultApis.virtualCards.wiseBusinessEmail}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        virtualCards: { ...v.virtualCards, wiseBusinessEmail: e.target.value }
                      }))
                    }
                    placeholder="Correo Wise Business"
                    className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-100 font-mono text-[11px]"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={vaultApis.virtualCards.wiseProfileId}
                      onChange={e =>
                        setVaultApis(v => ({
                          ...v,
                          virtualCards: { ...v.virtualCards, wiseProfileId: e.target.value }
                        }))
                      }
                      placeholder="Profile ID"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-100 font-mono text-[11px]"
                    />
                    <input
                      type="text"
                      value={vaultApis.virtualCards.wiseIbanOrRouting}
                      onChange={e =>
                        setVaultApis(v => ({
                          ...v,
                          virtualCards: { ...v.virtualCards, wiseIbanOrRouting: e.target.value }
                        }))
                      }
                      placeholder="IBAN / ACH Routing"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-100 font-mono text-[11px]"
                    />
                  </div>
                  <input
                    type="password"
                    value={vaultApis.virtualCards.wiseApiToken}
                    onChange={e =>
                      setVaultApis(v => ({
                        ...v,
                        virtualCards: { ...v.virtualCards, wiseApiToken: e.target.value }
                      }))
                    }
                    placeholder="Wise Personal/Business API Token"
                    className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-100 font-mono text-[11px]"
                  />
                </div>
              </div>
            </div>

            <div className="flex flex-wrap justify-end gap-3">
              <button
                type="submit"
                disabled={isSavingVaultApis || isSavingAll}
                className="px-5 py-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 font-bold text-xs uppercase tracking-wider flex items-center gap-2 transition disabled:opacity-60"
              >
                <ShieldCheck className="w-4 h-4 text-amber-400" />
                <span>
                  {isSavingVaultApis ? 'Cifrando APIs...' : 'Guardar Solo APIs'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => void executeSaveAllVault()}
                disabled={isSavingAll || isSavingVaultApis}
                className="px-6 py-3 rounded-xl bg-gradient-to-r from-amber-500 to-emerald-500 hover:from-amber-400 hover:to-emerald-400 text-slate-950 font-black text-xs uppercase tracking-wider shadow-lg flex items-center gap-2 transition active:scale-95 disabled:opacity-60"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>
                  {isSavingAll ? 'Guardando Todo...' : 'GUARDA TODO (APIs No-KYC + Cuentas + Firestore)'}
                </span>
              </button>
            </div>
          </form>
        ) : vaultSection === 'withdraw_accounts' ? (
          /* SECTION B: WITHDRAWAL & SETTLEMENT ACCOUNTS (USDT / BTC / PAYPAL / IBAN) */
          <form onSubmit={handleSaveWithdrawAccounts} className="space-y-6">
            <div className="p-4 rounded-xl bg-emerald-950/30 border border-emerald-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="text-xs font-bold text-emerald-300 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4" />
                  Enrutamiento Automático de Recargas & Ganancias a Cuenta USDT
                </div>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Todas las compras de monedas se registran contablemente hacia tu destino cripto principal con cifrado AES-256-GCM.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAutoConvertToUsdt(v => !v)}
                className={`px-4 py-2 rounded-xl text-xs font-black border transition shrink-0 ${
                  autoConvertToUsdt
                    ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                    : 'bg-slate-950 text-slate-400 border-slate-700'
                }`}
              >
                {autoConvertToUsdt ? 'AUTO-USDT: ACTIVO' : 'AUTO-USDT: PAUSADO'}
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="space-y-4">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-amber-400 flex items-center gap-1.5">
                  <QrCode className="w-4 h-4" />
                  Cuentas de Retiro Cripto (USDT / Bitcoin BTC)
                </h3>

                <div className="space-y-1.5">
                  <label className="text-xs text-slate-300 font-medium">Canal Principal de Liquidación</label>
                  <select
                    value={primarySettlementRail}
                    onChange={e => setPrimarySettlementRail(e.target.value as PrimarySettlementRail)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-amber-300 font-bold text-xs focus:outline-none focus:border-amber-500"
                  >
                    <option value="USDT">USDT Directo (TRC-20 / BEP-20 / ERC-20)</option>
                    <option value="BTC">Bitcoin (BTC Native SegWit)</option>
                    <option value="PAYPAL_BUSINESS">PayPal Business</option>
                    <option value="BANK_WIRE">Transferencia Bancaria IBAN / SWIFT</option>
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs text-slate-300 font-medium">Wallet USDT (Red TRC-20 Tron)</label>
                  <input
                    type="text"
                    value={trc20}
                    onChange={e => setTrc20(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 font-mono text-xs focus:outline-none focus:border-amber-500"
                    placeholder="TRX..."
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs text-slate-300 font-medium">Wallet USDT / USDC (Red ERC-20 Ethereum)</label>
                  <input
                    type="text"
                    value={erc20}
                    onChange={e => setErc20(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 font-mono text-xs focus:outline-none focus:border-amber-500"
                    placeholder="0x..."
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs text-slate-300 font-medium">Wallet USDT (Red BEP-20 BNB Smart Chain)</label>
                  <input
                    type="text"
                    value={bep20}
                    onChange={e => setBep20(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 font-mono text-xs focus:outline-none focus:border-amber-500"
                    placeholder="0x..."
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs text-slate-300 font-medium">Dirección Bitcoin (BTC Native SegWit)</label>
                  <input
                    type="text"
                    value={btcAddress}
                    onChange={e => setBtcAddress(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-amber-200 font-mono text-xs focus:outline-none focus:border-amber-500"
                    placeholder="bc1q..."
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs text-slate-300 font-medium">Binance Pay Merchant ID (Opcional)</label>
                  <input
                    type="text"
                    value={binancePayId}
                    onChange={e => setBinancePayId(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 font-mono text-xs focus:outline-none focus:border-amber-500"
                    placeholder="Solo Merchant ID comercial"
                  />
                </div>
              </div>

              <div className="space-y-4">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-cyan-400 flex items-center gap-1.5">
                  <Building2 className="w-4 h-4" />
                  PayPal, Pasarela de Tarjetas & Banco
                </h3>

                <div className="space-y-1.5">
                  <label className="text-xs text-slate-300 font-medium">Pasarela de Tarjeta Débito / Crédito</label>
                  <select
                    value={cardGatewayProvider}
                    onChange={e => setCardGatewayProvider(e.target.value as CardGatewayProvider)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-cyan-300 font-bold text-xs focus:outline-none focus:border-cyan-500"
                  >
                    <option value="CRYPTOMUS">Cryptomus (Sin KYC — Tarjeta/Crypto → USDT)</option>
                    <option value="OXAPAY">OxaPay (Sin KYC — Multi-Crypto Directo)</option>
                    <option value="PLISIO">Plisio (Sin KYC — USDT/BTC/XMR)</option>
                    <option value="NOWPAYMENTS_CARD_TO_CRYPTO">NOWPayments / Banxa (Tarjeta Visa/MC → USDT/BTC directo)</option>
                    <option value="BTCPAY_SERVER">BTCPay Server (VPS Debian 13, 0% comisión)</option>
                    <option value="MOONPAY_ONRAMP">MoonPay / Transak (On-Ramp Fiat → Wallet)</option>
                    <option value="PAYPAL_BUSINESS">PayPal Business Checkout</option>
                    <option value="STRIPE_DIGITAL">Stripe Merchant</option>
                  </select>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div className="sm:col-span-2 space-y-1.5">
                    <label className="text-xs text-slate-300 font-medium">Correo PayPal de Retiro</label>
                    <input
                      type="email"
                      value={paypal}
                      onChange={e => setPaypal(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 font-mono text-xs focus:outline-none focus:border-cyan-500"
                      placeholder="pagos@tuempresa.com"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs text-slate-300 font-medium">Tipo Cuenta</label>
                    <select
                      value={paypalMode}
                      onChange={e => setPaypalMode(e.target.value as 'BUSINESS' | 'PERSONAL')}
                      className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-emerald-300 font-bold text-xs focus:outline-none focus:border-cyan-500"
                    >
                      <option value="BUSINESS">Business</option>
                      <option value="PERSONAL">Personal</option>
                    </select>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs text-slate-300 font-medium">Nombre del Comerciante / Bóveda</label>
                  <input
                    type="text"
                    value={merchant}
                    onChange={e => setMerchant(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 font-mono text-xs focus:outline-none focus:border-cyan-500"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs text-slate-300 font-medium">IBAN Bancario & SWIFT/BIC</label>
                  <input
                    type="text"
                    value={iban}
                    onChange={e => setIban(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 font-mono text-xs focus:outline-none focus:border-cyan-500"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs text-slate-300 font-medium">Titular de la Cuenta</label>
                  <input
                    type="text"
                    value={holder}
                    onChange={e => setHolder(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 font-mono text-xs focus:outline-none focus:border-cyan-500"
                  />
                </div>

                <div className="p-3.5 rounded-xl bg-cyan-950/30 border border-cyan-500/30 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-bold text-cyan-300">Modo Pruebas Virtual (Máx. 10 Testers)</div>
                    <div className="text-[11px] text-slate-400">Habilita tester01..tester10 y bitácora QA continua</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setVmTestModeEnabled(v => !v)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-black border shrink-0 ${
                      vmTestModeEnabled
                        ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                        : 'bg-slate-950 text-slate-400 border-slate-700'
                    }`}
                  >
                    {vmTestModeEnabled ? 'VM QA: ON (10)' : 'VM QA: OFF'}
                  </button>
                </div>
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={isSavingWithdrawAccounts}
                className="px-6 py-3 rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 hover:from-emerald-400 text-slate-950 font-black text-xs uppercase tracking-wider shadow-lg flex items-center gap-2 transition active:scale-95 disabled:opacity-60"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>
                  {withdrawAccountsSaved
                    ? '¡Cuentas Guardadas y Cifradas!'
                    : isSavingWithdrawAccounts
                    ? 'Cifrando en Servidor...'
                    : 'Guardar Cuentas de Retiro (AES-256-GCM)'}
                </span>
              </button>
            </div>
          </form>
        ) : vaultSection === 'webhooks_firestore' ? (
          /* SECTION C: BTCPAY SERVER WEBHOOK HANDLER & SQLITE WAL ATOMIC SYNC */
          <div className="space-y-6">
            <div className="p-5 rounded-2xl bg-slate-950/90 border border-cyan-500/35 space-y-4">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="space-y-1">
                  <h3 className="text-sm font-bold text-cyan-300 flex items-center gap-2">
                    <Webhook className="w-4 h-4" />
                    Endpoint Receptor de Webhooks BTCPay Server (HMAC-SHA256 BTCPay-Sig)
                  </h3>
                  <p className="text-xs text-slate-400 max-w-2xl">
                    Configura esta URL en tu BTCPay Server para procesar los eventos{' '}
                    <code className="text-emerald-300">InvoiceSettled</code> e{' '}
                    <code className="text-emerald-300">InvoicePaymentSettled</code> tras confirmación en la cadena de bloques y acreditar los saldos automáticamente en <strong>SQLite WAL</strong>.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <span className="px-3 py-2 rounded-xl text-xs font-black border bg-emerald-500/15 text-emerald-300 border-emerald-500/40 flex items-center gap-1.5">
                    <Database className="w-3.5 h-3.5" />
                    <span>SQLite WAL Sincronizado</span>
                  </span>
                  <button
                    type="button"
                    onClick={fetchBtcpayWebhooks}
                    disabled={isLoadingWebhooks}
                    className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-200 flex items-center gap-1.5"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isLoadingWebhooks ? 'animate-spin' : ''}`} />
                    <span>Actualizar Cola</span>
                  </button>
                </div>
              </div>

              {/* Copyable Webhook URL & Strict HMAC Badge */}
              <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <div className="space-y-1">
                  <div className="font-mono text-emerald-300 break-all">
                    POST {typeof window !== 'undefined' ? window.location.origin : 'https://tudominio.com'}/api/webhooks/btcpay
                  </div>
                  <div className="text-[11px] text-cyan-300/90 flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span>
                      Validación HMAC-SHA256 (<code>BTCPay-Sig</code>) activa y pre-armada con la clave unificada de bóveda.
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const url = `${window.location.origin}/api/webhooks/btcpay`;
                    void navigator.clipboard?.writeText(url);
                    setCopiedWebhookUrl(true);
                    setTimeout(() => setCopiedWebhookUrl(false), 2000);
                  }}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-bold text-[11px] flex items-center gap-1.5 shrink-0"
                >
                  {copiedWebhookUrl ? <ClipboardCheck className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedWebhookUrl ? 'URL Copiada' : 'Copiar URL Webhook'}</span>
                </button>
              </div>

              {simFeedback && (
                <div
                  className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
                    simFeedback.ok
                      ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-200'
                      : 'bg-rose-950/50 border-rose-500/40 text-rose-200'
                  }`}
                >
                  {simFeedback.ok ? <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" /> : <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />}
                  <span>{simFeedback.message}</span>
                </div>
              )}
            </div>

            {/* Signed Webhook Simulator for Local / Pre-VPS Testing */}
            <form
              onSubmit={handleSimulateBtcpayWebhook}
              className="p-5 rounded-2xl bg-slate-950/80 border border-amber-500/30 space-y-4 text-xs"
            >
              <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
                <h4 className="font-bold text-amber-300 flex items-center gap-2">
                  <Play className="w-4 h-4" />
                  Simulador de Webhook BTCPay Firmado (HMAC-SHA256 → SQLite WAL)
                </h4>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-900 text-slate-300 border border-slate-700">
                  Idempotente por deliveryId
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">Correo del Jugador / Tester</label>
                  <input
                    type="text"
                    value={simEmail}
                    onChange={e => setSimEmail(e.target.value)}
                    placeholder="jugador@correo.com"
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">Monedas a Acreditar</label>
                  <input
                    type="number"
                    min={1}
                    value={simCoins}
                    onChange={e => setSimCoins(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">Monto USD Liquidado</label>
                  <input
                    type="number"
                    min={1}
                    step="0.01"
                    value={simUsd}
                    onChange={e => setSimUsd(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-slate-300 font-medium">Tipo de Evento BTCPay</label>
                  <select
                    value={simEventType}
                    onChange={e =>
                      setSimEventType(
                        e.target.value as 'InvoiceSettled' | 'InvoicePaymentSettled' | 'InvoiceProcessing' | 'ManualTest'
                      )
                    }
                    className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-cyan-300 font-bold"
                  >
                    <option value="InvoiceSettled">InvoiceSettled (Confirmado On-Chain)</option>
                    <option value="InvoicePaymentSettled">InvoicePaymentSettled (Liquidado)</option>
                    <option value="InvoiceProcessing">InvoiceProcessing (Pendiente 0 conf)</option>
                    <option value="ManualTest">ManualTest (Prueba de flujo)</option>
                  </select>
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={isSimulatingWebhook}
                  className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-cyan-500 to-emerald-500 hover:from-cyan-400 hover:to-emerald-400 text-slate-950 font-black uppercase tracking-wider text-xs flex items-center gap-2 transition active:scale-95 disabled:opacity-60"
                >
                  <Zap className="w-3.5 h-3.5" />
                  <span>
                    {isSimulatingWebhook ? 'Procesando Webhook...' : 'Disparar Webhook Firmado y Acreditar'}
                  </span>
                </button>
              </div>
            </form>

            {/* Backend SQLite Webhook Ledger */}
            <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800 space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-bold text-slate-200 uppercase tracking-wider">
                  Libro Mayor de Webhooks BTCPay (SQLite + HMAC-SHA256)
                </h4>
                <span className="text-[11px] font-mono text-slate-400">{webhookEvents.length} eventos</span>
              </div>
              {webhookEvents.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center">
                  No hay webhooks recibidos aún. Dispara una prueba arriba o envía un POST desde tu nodo BTCPay.
                </p>
              ) : (
                <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                  {webhookEvents.map(ev => (
                    <div
                      key={ev.id}
                      className="p-3 rounded-xl bg-slate-900/90 border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono font-bold text-cyan-300">{ev.eventType}</span>
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-950 text-slate-400 border border-slate-800">
                            {ev.invoiceId}
                          </span>
                          {ev.signatureVerified && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                              HMAC OK
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-400 truncate">
                          {ev.userEmail} · <strong className="text-amber-300">+{ev.coinsCredited} mo</strong> (${ev.amountUSD.toFixed(2)} USD)
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {ev.blockchainConfirmed ? (
                          <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-bold">
                            Acreditado en SQLite
                          </span>
                        ) : (
                          <span className="px-2.5 py-1 rounded-lg bg-slate-800 text-slate-400 text-[10px]">
                            Sin confirmación final
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          /* SECTION D: DETERMINISTIC NON-AI RECOMMENDATIONS */
          <div className="space-y-5">
            <div className="p-5 rounded-2xl bg-indigo-950/30 border border-indigo-500/35 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-indigo-200 flex items-center gap-2">
                  <ListChecks className="w-4 h-4 text-indigo-400" />
                  Recomendaciones Operativas y de Seguridad (100% Sin IA — Motor de Reglas Fijas)
                </h3>
                <p className="text-xs text-slate-400">
                  Evaluación determinista basada directamente en el estado actual de tus claves cifradas, estado de Firestore, canales anti-congelamiento y límites del 30%.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <span className="px-3 py-1.5 rounded-lg bg-slate-900 border border-indigo-500/40 text-indigo-300 text-[10px] font-mono font-bold">
                  SIN LLM / SIN IA · DETERMINISTA
                </span>
                <button
                  type="button"
                  disabled={isApplyingRecs}
                  onClick={() => void handleApplyAllRecommendations()}
                  className="px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 hover:from-emerald-400 hover:to-cyan-400 text-slate-950 font-black text-xs uppercase tracking-wider shadow flex items-center gap-1.5 transition active:scale-95 disabled:opacity-60"
                >
                  <ShieldCheck className="w-4 h-4" />
                  <span>{isApplyingRecs ? 'Aplicando...' : 'Aplicar Todas las Sugerencias'}</span>
                </button>
              </div>
            </div>

            {recFeedback && (
              <div
                className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
                  recFeedback.ok
                    ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-200'
                    : 'bg-rose-950/50 border-rose-500/40 text-rose-200'
                }`}
              >
                {recFeedback.ok ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                )}
                <span>{recFeedback.message}</span>
              </div>
            )}

            {/* Unified Security Key Summary (VM -> VPS Rotation Guide) */}
            <div className="p-4 rounded-2xl bg-slate-950/90 border border-amber-500/35 flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs">
              <div className="space-y-1">
                <div className="font-bold text-amber-300 flex items-center gap-2">
                  <KeyRound className="w-4 h-4" />
                  Clave Maestra Unificada Activa para VM / Pruebas Locales
                </div>
                <p className="text-slate-400">
                  Aplicada de forma unificada en <strong className="text-slate-200">OWNER_MASTER_KEY</strong>,{' '}
                  <strong className="text-slate-200">DB_ENCRYPTION_KEY (AES-256-GCM)</strong>,{' '}
                  <strong className="text-slate-200">SESSION_SECRET (HMAC-SHA256)</strong>,{' '}
                  <strong className="text-slate-200">BTCPAY_WEBHOOK_SECRET</strong>,{' '}
                  <strong className="text-slate-200">NOWPAYMENTS_IPN_SECRET</strong> y credenciales locales de{' '}
                  <strong className="text-slate-200">PostgreSQL 17</strong>. Al instalar en tu VPS público con{' '}
                  <code className="text-cyan-300">--vps-prod</code> podrás rotar cada llave por separado.
                </p>
              </div>
              <span className="px-3 py-1 rounded-lg bg-amber-500/15 border border-amber-500/40 text-amber-300 font-mono text-[10px] font-bold shrink-0">
                UNIFICADA EN VM · ROTAR EN VPS
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {buildDeterministicVaultRecommendations({
                vaultApis,
                vaultApiFlags,
                payoutConfig,
                isFirestoreConnected: true,
                webhookPendingSyncCount: webhookEvents.filter(e => e.blockchainConfirmed && !e.firestoreSynced).length,
                economyConfig: {
                  vaultRetentionPct: vaultRetentionRate,
                  redemptionFeePct: redemptionFeeRate,
                  transferFeePct: transferFeeRate,
                  maxWithdrawalRatioPct: 30,
                  transferLimitDailyPct: transferLimitDailyPct ?? 0,
                  transferLimitWeeklyPct: transferLimitWeeklyPct ?? 0,
                  transferLimitMonthlyPct: transferLimitMonthlyPct ?? 0,
                  updatedAt: Date.now(),
                  updatedBy: OWNER_EMAIL
                }
              }).map(rec => (
                <div
                  key={rec.id}
                  className={`p-4 rounded-2xl bg-slate-950/90 border space-y-2.5 text-xs ${
                    rec.status === 'OPTIMAL'
                      ? 'border-emerald-500/35'
                      : rec.status === 'ACTION_REQUIRED'
                      ? 'border-amber-500/45'
                      : 'border-cyan-500/35'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-slate-900 text-slate-300 border border-slate-800">
                      {rec.category}
                    </span>
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded border ${
                        rec.status === 'OPTIMAL'
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                          : rec.status === 'ACTION_REQUIRED'
                          ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                          : 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40'
                      }`}
                    >
                      {rec.status === 'OPTIMAL'
                        ? 'ÓPTIMO'
                        : rec.status === 'ACTION_REQUIRED'
                        ? 'ACCIÓN REQUERIDA'
                        : 'RECOMENDADO'}
                    </span>
                  </div>
                  <h4 className="font-bold text-slate-100 text-sm">{rec.title}</h4>
                  <div className="text-[11px] font-mono text-amber-300/90">{rec.ruleTrigger}</div>
                  <p className="text-slate-300 leading-relaxed">{rec.recommendation}</p>
                  <div className="pt-2 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] text-cyan-300 font-medium">
                      Paso siguiente: {rec.actionHint}
                    </span>
                    {(rec.id === 'rec_btcpay_webhook' || rec.id === 'rec_virtual_cards' || rec.id === 'rec_paypal_rest_api') && (
                      <button
                        type="button"
                        onClick={() => setVaultSection('apis')}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-bold text-[10px] transition"
                      >
                        Abrir APIs & Tarjetas
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
