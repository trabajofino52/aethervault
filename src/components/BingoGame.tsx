import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useGame } from '../context/GameContext';
import { CasinoTableBar } from './CasinoTableBar';
import { soundFx } from '../utils/audio';
import {
  Sparkles,
  Play,
  Pause,
  RotateCcw,
  Check,
  Star,
  Trophy,
  ShieldCheck,
  Users,
  Grid,
  Zap,
  AlertTriangle,
  Award
} from 'lucide-react';

type BingoViewState = 'TITLE_MENU' | 'PLAYING' | 'ROUND_SUMMARY';
type BingoMode = 'SPEED_75' | 'TOURNAMENT_75';
type BingoPattern = 'LINE' | 'FOUR_CORNERS' | 'DIAGONAL_X' | 'BLACKOUT';

interface BingoCardData {
  cardIndex: number;
  serial: string;
  grid: number[][];
}

interface BingoRivalData {
  id: string;
  name: string;
  badge: string;
  matchedCount: number;
  lineDone: boolean;
  cornersDone: boolean;
  blackoutDone: boolean;
  closestLineRemaining: number;
  blackoutRemaining: number;
}

interface BingoClaimRecord {
  pattern: BingoPattern;
  cardIndex: number;
  ballNumberAtClaim: number;
  payoutCoins: number;
  rankBonusLabel: string;
  claimedAt: number;
}

const BINGO_LETTERS = ['B', 'I', 'N', 'G', 'O'] as const;
const LETTER_CLASSES: Record<string, string> = {
  B: 'text-cyan-300 bg-cyan-950/70 border-cyan-500/40',
  I: 'text-emerald-300 bg-emerald-950/70 border-emerald-500/40',
  N: 'text-amber-300 bg-amber-950/70 border-amber-500/40',
  G: 'text-rose-300 bg-rose-950/70 border-rose-500/40',
  O: 'text-indigo-300 bg-indigo-950/70 border-indigo-500/40'
};

function getBallLetter(num: number): string {
  if (num <= 15) return 'B';
  if (num <= 30) return 'I';
  if (num <= 45) return 'N';
  if (num <= 60) return 'G';
  return 'O';
}

function getBallBubbleClass(num: number): string {
  if (num <= 15) return 'from-cyan-500 to-blue-600 text-slate-950 border-cyan-300';
  if (num <= 30) return 'from-emerald-400 to-teal-600 text-slate-950 border-emerald-200';
  if (num <= 45) return 'from-amber-400 to-orange-500 text-slate-950 border-amber-200';
  if (num <= 60) return 'from-rose-400 to-pink-600 text-white border-rose-200';
  return 'from-indigo-400 to-purple-600 text-white border-indigo-200';
}

function checkLocalPattern(grid: number[][], markedSet: Set<number>, pattern: BingoPattern): boolean {
  const isMarked = (r: number, c: number) => grid[r][c] === 0 || markedSet.has(grid[r][c]);

  if (pattern === 'FOUR_CORNERS') {
    return isMarked(0, 0) && isMarked(0, 4) && isMarked(4, 0) && isMarked(4, 4);
  }
  if (pattern === 'DIAGONAL_X') {
    for (let i = 0; i < 5; i += 1) {
      if (!isMarked(i, i) || !isMarked(i, 4 - i)) return false;
    }
    return true;
  }
  if (pattern === 'BLACKOUT') {
    for (let r = 0; r < 5; r += 1) {
      for (let c = 0; c < 5; c += 1) {
        if (!isMarked(r, c)) return false;
      }
    }
    return true;
  }
  for (let r = 0; r < 5; r += 1) {
    if ([0, 1, 2, 3, 4].every(c => isMarked(r, c))) return true;
  }
  for (let c = 0; c < 5; c += 1) {
    if ([0, 1, 2, 3, 4].every(r => isMarked(r, c))) return true;
  }
  if ([0, 1, 2, 3, 4].every(i => isMarked(i, i))) return true;
  if ([0, 1, 2, 3, 4].every(i => isMarked(i, 4 - i))) return true;
  return false;
}

const PATTERN_META: Array<{ id: BingoPattern; label: string; multText: string }> = [
  { id: 'LINE', label: 'Línea', multText: 'Hasta 2.2x' },
  { id: 'FOUR_CORNERS', label: '4 Esquinas', multText: 'Hasta 2.6x' },
  { id: 'DIAGONAL_X', label: 'Cruz X', multText: '4.5x' },
  { id: 'BLACKOUT', label: 'Cartón Lleno', multText: 'Hasta 20x' }
];

export const BingoGame: React.FC = () => {
  const {
    coins,
    authToken,
    setIsStoreOpen,
    openAuthModal,
    addNotification,
    applyAuthoritativeServerBalance
  } = useGame();

  const [viewState, setViewState] = useState<BingoViewState>('TITLE_MENU');
  const [mode, setMode] = useState<BingoMode>('SPEED_75');
  const [cardsCount, setCardsCount] = useState<number>(2);
  const [stakePerCard, setStakePerCard] = useState<number>(25);
  const [manualPrecisionMode, setManualPrecisionMode] = useState<boolean>(false);

  const [roundId, setRoundId] = useState<string>('');
  const [cards, setCards] = useState<BingoCardData[]>([]);
  const [revealedBalls, setRevealedBalls] = useState<number[]>([]);
  const [daubedNumbers, setDaubedNumbers] = useState<Set<number>>(new Set([0]));
  const [rivals, setRivals] = useState<BingoRivalData[]>([]);
  const [claimedPatterns, setClaimedPatterns] = useState<BingoClaimRecord[]>([]);
  const [roundHash, setRoundHash] = useState<string>('');
  const [seedReveal, setSeedReveal] = useState<string>('');
  const [totalPayoutCoins, setTotalPayoutCoins] = useState<number>(0);

  const [isAutoCalling, setIsAutoCalling] = useState<boolean>(false);
  const [isBusy, setIsBusy] = useState<boolean>(false);
  const [showMasterBoard, setShowMasterBoard] = useState<boolean>(true);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [recentHistory, setRecentHistory] = useState<
    Array<{ id: string; mode: string; cardsCount: number; totalStake: number; payoutCoins: number; revealedCount: number }>
  >([]);

  const totalStake = cardsCount * stakePerCard;
  const calledSet = useMemo(() => new Set<number>([0, ...revealedBalls]), [revealedBalls]);
  const lastBall = revealedBalls.length > 0 ? revealedBalls[revealedBalls.length - 1] : null;
  const previousBalls = useMemo(
    () => (revealedBalls.length > 1 ? revealedBalls.slice(-6, -1).reverse() : []),
    [revealedBalls]
  );

  const loadBingoHistory = useCallback(async () => {
    if (!authToken) return;
    try {
      const res = await fetch('/api/bingo/history', {
        credentials: 'same-origin',
        headers: { Authorization: `Bearer ${authToken}` }
      });
      if (res.ok) {
        const data = (await res.json()) as { rounds?: typeof recentHistory };
        if (Array.isArray(data.rounds)) {
          setRecentHistory(data.rounds.slice(0, 5));
        }
      }
    } catch {
      // ignore offline
    }
  }, [authToken]);

  useEffect(() => {
    void loadBingoHistory();
  }, [loadBingoHistory]);

  const handleStartRound = async () => {
    if (!authToken) {
      openAuthModal('LOGIN');
      addNotification('Inicia Sesión', 'Inicia sesión para jugar rondas de Bingo verificadas en el servidor.', 'info');
      return;
    }
    if (coins < totalStake) {
      soundFx.playClick();
      addNotification(
        'Saldo Insuficiente',
        `Necesitas ${totalStake.toLocaleString()} monedas para comprar ${cardsCount} cartón(es).`,
        'info'
      );
      setIsStoreOpen(true);
      return;
    }

    setIsBusy(true);
    setStatusNotice(null);
    setSeedReveal('');
    try {
      const res = await fetch('/api/bingo/start', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({
          mode,
          cardsCount,
          stakePerCard
        })
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        round?: {
          roundId: string;
          cards: BingoCardData[];
          revealedBalls: number[];
          rivals: BingoRivalData[];
          claimedPatterns: BingoClaimRecord[];
          roundHash: string;
          totalStake: number;
          updatedCoinsBalance: number;
        };
      };

      if (!res.ok || !data.ok || !data.round) {
        addNotification('No se pudo iniciar Bingo', data.error || 'Error al crear ronda de Bingo.', 'security');
        return;
      }

      setRoundId(data.round.roundId);
      setCards(data.round.cards);
      setRevealedBalls(data.round.revealedBalls);
      setDaubedNumbers(new Set([0]));
      setRivals(data.round.rivals);
      setClaimedPatterns([]);
      setRoundHash(data.round.roundHash);
      setTotalPayoutCoins(0);
      setIsAutoCalling(true);
      setViewState('PLAYING');

      applyAuthoritativeServerBalance({
        nextCoinsBalance: data.round.updatedCoinsBalance,
        deltaCoins: -data.round.totalStake,
        game: 'Bingo',
        title: `Bingo 75 (${mode === 'TOURNAMENT_75' ? 'Gran Torneo' : 'Torneo Rápido'})`,
        details: `${cardsCount} cartones · ${stakePerCard} mo/cartón`,
        serverSeedHash: data.round.roundHash,
        won: false
      });

      soundFx.playCardDeal();
    } catch {
      addNotification('Error de Red', 'No se pudo conectar con el motor de Bingo del servidor.', 'security');
    } finally {
      setIsBusy(false);
    }
  };

  const handleDrawBalls = useCallback(
    async (step: number = 1) => {
      if (!authToken || !roundId || isBusy || viewState !== 'PLAYING') return;
      setIsBusy(true);
      try {
        const res = await fetch('/api/bingo/draw', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`
          },
          body: JSON.stringify({ roundId, step })
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          revealedBalls?: number[];
          newBalls?: number[];
          rivals?: BingoRivalData[];
          status?: 'ACTIVE' | 'FINISHED';
          seedReveal?: string;
        };
        if (!res.ok || !data.ok || !Array.isArray(data.revealedBalls)) return;

        setRevealedBalls(data.revealedBalls);
        if (Array.isArray(data.rivals)) setRivals(data.rivals);
        if (data.seedReveal) setSeedReveal(data.seedReveal);

        if (!manualPrecisionMode) {
          setDaubedNumbers(new Set([0, ...data.revealedBalls]));
        }

        if (data.newBalls && data.newBalls.length > 0) {
          soundFx.playRouletteTick();
        }

        if (data.status === 'FINISHED' || data.revealedBalls.length >= 75) {
          setIsAutoCalling(false);
          setViewState('ROUND_SUMMARY');
          void loadBingoHistory();
        }
      } catch {
        // ignore transient polling failure
      } finally {
        setIsBusy(false);
      }
    },
    [authToken, roundId, isBusy, viewState, manualPrecisionMode, loadBingoHistory]
  );

  // Auto-bombo interval when Playing
  useEffect(() => {
    if (viewState !== 'PLAYING' || !isAutoCalling) return;
    const timer = window.setInterval(() => {
      void handleDrawBalls(1);
    }, 1550);
    return () => window.clearInterval(timer);
  }, [viewState, isAutoCalling, handleDrawBalls]);

  const handleCellClick = (num: number) => {
    if (num === 0 || viewState !== 'PLAYING') return;
    if (!calledSet.has(num)) {
      soundFx.playClick();
      setStatusNotice(`El número ${getBallLetter(num)}-${num} aún no sale del bombo.`);
      return;
    }
    setDaubedNumbers(prev => {
      const next = new Set(prev);
      next.add(num);
      return next;
    });
    soundFx.playCoinChime();
    setStatusNotice(null);
  };

  const findEligibleCardForPattern = useCallback(
    (pattern: BingoPattern): number => {
      const activeSet = manualPrecisionMode ? daubedNumbers : calledSet;
      for (let i = 0; i < cards.length; i += 1) {
        if (checkLocalPattern(cards[i].grid, activeSet, pattern)) {
          return i;
        }
      }
      return -1;
    },
    [cards, manualPrecisionMode, daubedNumbers, calledSet]
  );

  const handleClaimPattern = async (pattern: BingoPattern) => {
    if (!authToken || !roundId || isBusy) return;
    const matchingCardIndex = findEligibleCardForPattern(pattern);
    const cardIdxToSend = matchingCardIndex >= 0 ? matchingCardIndex : 0;

    setIsBusy(true);
    try {
      const res = await fetch('/api/bingo/claim', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({
          roundId,
          pattern,
          cardIndex: cardIdxToSend,
          manualPrecisionBonus: manualPrecisionMode
        })
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        cheatAttempt?: boolean;
        message?: string;
        claim?: BingoClaimRecord;
        claimedPatterns?: BingoClaimRecord[];
        totalPayoutCoins?: number;
        updatedCoinsBalance?: number;
        roundFinished?: boolean;
        seedReveal?: string;
      };

      if (!res.ok || !data.ok || !data.claim) {
        soundFx.playClick();
        setStatusNotice(data.error || 'No cumples este patrón todavía.');
        if (data.cheatAttempt) {
          addNotification('Verificación Anti-Trampa', data.error || 'Reclamo rechazado por el servidor.', 'security');
        }
        return;
      }

      if (Array.isArray(data.claimedPatterns)) setClaimedPatterns(data.claimedPatterns);
      if (typeof data.totalPayoutCoins === 'number') setTotalPayoutCoins(data.totalPayoutCoins);
      if (data.seedReveal) setSeedReveal(data.seedReveal);

      applyAuthoritativeServerBalance({
        nextCoinsBalance: data.updatedCoinsBalance,
        deltaCoins: data.claim.payoutCoins,
        game: 'Bingo',
        title: `Bingo Premio: ${data.claim.rankBonusLabel}`,
        details: `${pattern} en Cartón #${data.claim.cardIndex + 1} (bola ${data.claim.ballNumberAtClaim}/75) · +${data.claim.payoutCoins} mo`,
        serverSeedHash: roundHash,
        revealedSeed: data.seedReveal,
        won: true
      });

      addNotification(
        `🎉 ¡${data.claim.rankBonusLabel}!`,
        `Ganaste +${data.claim.payoutCoins.toLocaleString()} monedas en Bingo 75.`,
        'reward',
        data.claim.payoutCoins
      );

      if (data.roundFinished) {
        setIsAutoCalling(false);
        setViewState('ROUND_SUMMARY');
        void loadBingoHistory();
      }
    } catch {
      addNotification('Error de Red', 'No se pudo validar tu premio de Bingo.', 'security');
    } finally {
      setIsBusy(false);
    }
  };

  const handleFinishEarly = async () => {
    setIsAutoCalling(false);
    if (authToken && roundId) {
      try {
        const res = await fetch('/api/bingo/finish', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`
          },
          body: JSON.stringify({ roundId })
        });
        const data = (await res.json().catch(() => ({}))) as { seedReveal?: string };
        if (data.seedReveal) setSeedReveal(data.seedReveal);
      } catch {
        // ignore
      }
    }
    setViewState('ROUND_SUMMARY');
    void loadBingoHistory();
  };

  return (
    <div className="space-y-6 pb-16">
      <CasinoTableBar gameTitle="Bingo Profesional 75" userBetAmount={viewState === 'PLAYING' ? totalStake : 0} />

      {/* ====================================================================
          STATE 1: TITLE_MENU (Lobby de Selección de Cartones & Apuesta)
         ==================================================================== */}
      {viewState === 'TITLE_MENU' && (
        <div className="rounded-3xl bg-slate-900 border border-slate-800 shadow-2xl overflow-hidden">
          <div className="grid grid-cols-1 lg:grid-cols-12">
            {/* Left Showcase / Configuration */}
            <div className="lg:col-span-7 p-6 sm:p-8 space-y-6">
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-amber-400">
                  <Sparkles className="w-4 h-4" />
                  <span>Sala Competitiva de 75 Bolas · Sorteo Sellado en Servidor</span>
                </div>
                <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-100 font-display">
                  Bingo Profesional 75
                </h1>
                <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                  Compite contra jugadores en tiempo real por Línea, 4 Esquinas, Cruz X y Cartón Lleno. Cada bola es generada y verificada matemáticamente en el servidor.
                </p>
              </div>

              {/* Mode Selection */}
              <div className="space-y-2">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-400">
                  Modalidad de Torneo
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setMode('SPEED_75');
                      soundFx.playClick();
                    }}
                    className={`p-4 rounded-2xl border text-left transition-all ${
                      mode === 'SPEED_75'
                        ? 'bg-amber-500/15 border-amber-400 text-slate-100 shadow-lg shadow-amber-500/10'
                        : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-bold text-slate-100">Torneo Rápido 75</span>
                      <Zap className={`w-4 h-4 ${mode === 'SPEED_75' ? 'text-amber-400' : 'text-slate-600'}`} />
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1">
                      Bono 20x Speed Jackpot si completas el cartón en 46 bolas o menos.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setMode('TOURNAMENT_75');
                      soundFx.playClick();
                    }}
                    className={`p-4 rounded-2xl border text-left transition-all ${
                      mode === 'TOURNAMENT_75'
                        ? 'bg-emerald-500/15 border-emerald-400 text-slate-100 shadow-lg shadow-emerald-500/10'
                        : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-bold text-slate-100">Gran Torneo +15%</span>
                      <Trophy className={`w-4 h-4 ${mode === 'TOURNAMENT_75' ? 'text-emerald-400' : 'text-slate-600'}`} />
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1">
                      Multiplicador adicional +15% en todos los patrones ganadores de la ronda.
                    </p>
                  </button>
                </div>
              </div>

              {/* Cards Count & Stake Per Card */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                <div className="space-y-2">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-400">
                    Cantidad de Cartones
                  </label>
                  <div className="grid grid-cols-4 gap-2">
                    {[1, 2, 3, 4].map(cnt => (
                      <button
                        key={cnt}
                        type="button"
                        onClick={() => {
                          setCardsCount(cnt);
                          soundFx.playClick();
                        }}
                        className={`min-h-[44px] rounded-xl font-bold text-sm font-mono tabular-nums border transition-all ${
                          cardsCount === cnt
                            ? 'bg-amber-500 text-slate-950 border-amber-300 shadow'
                            : 'bg-slate-950 text-slate-300 border-slate-800 hover:border-slate-600'
                        }`}
                      >
                        {cnt}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-400">
                    Apuesta por Cartón (MO)
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {[10, 25, 50, 100, 250, 500].map(amt => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => {
                          setStakePerCard(amt);
                          soundFx.playClick();
                        }}
                        className={`min-h-[44px] rounded-xl font-bold text-xs font-mono tabular-nums border transition-all ${
                          stakePerCard === amt
                            ? 'bg-emerald-500 text-slate-950 border-emerald-300 shadow'
                            : 'bg-slate-950 text-slate-300 border-slate-800 hover:border-slate-600'
                        }`}
                      >
                        {amt} mo
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Daub Mode Toggle */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl bg-slate-950/80 border border-slate-800">
                <div>
                  <div className="text-xs font-bold text-slate-200">
                    Modo Manual Competitivo (+15% Bono de Precisión)
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {manualPrecisionMode
                      ? 'Activo: Toca cada casilla cuando salga del bombo para ganar +15% extra.'
                      : 'Desactivado: El sistema marca automáticamente cada bola cantada.'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setManualPrecisionMode(v => !v);
                    soundFx.playClick();
                  }}
                  className={`min-h-[40px] px-4 py-2 rounded-xl text-xs font-bold border transition-colors shrink-0 ${
                    manualPrecisionMode
                      ? 'bg-emerald-500 text-slate-950 border-emerald-300'
                      : 'bg-slate-800 text-slate-300 border-slate-700 hover:border-slate-500'
                  }`}
                >
                  {manualPrecisionMode ? 'Manual (+15%) Activo' : 'Marcado Automático'}
                </button>
              </div>

              {/* Start CTA */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-2 border-t border-slate-800">
                <div>
                  <div className="text-[11px] text-slate-400 uppercase font-bold">Total de Entrada</div>
                  <div className="text-2xl font-black text-amber-300 font-mono tabular-nums">
                    {totalStake.toLocaleString()} mo
                    <span className="text-xs font-normal text-slate-400 ml-2">
                      (${(totalStake * 0.8).toFixed(2)} USD)
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleStartRound()}
                  className="min-h-[48px] px-7 py-3 rounded-2xl bg-gradient-to-r from-amber-500 via-amber-400 to-amber-500 hover:from-amber-400 hover:to-amber-300 text-slate-950 font-black text-sm shadow-xl shadow-amber-500/20 flex items-center justify-center gap-2 transition-transform active:scale-95 disabled:opacity-50"
                >
                  <Play className="w-4 h-4 fill-slate-950" />
                  <span>{isBusy ? 'Sellando Sorteo...' : 'Comprar Cartones y Empezar'}</span>
                </button>
              </div>
            </div>

            {/* Right Payout Table & Verification Box */}
            <div className="lg:col-span-5 bg-slate-950/90 border-t lg:border-t-0 lg:border-l border-slate-800 p-6 sm:p-8 flex flex-col justify-between space-y-6">
              <div className="space-y-4">
                <div className="relative h-36 rounded-2xl overflow-hidden border border-slate-800">
                  <img
                    src="/src/assets/images/bingo_hall_banner_1796155098268.jpg"
                    alt="Bingo Profesional 75"
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/30 to-transparent" />
                  <div className="absolute bottom-3 left-3 text-xs font-bold text-amber-300">
                    Premios Acumulables por Ronda
                  </div>
                </div>

                <div className="space-y-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                    Tabla Oficial de Pagos (sobre apuesta por cartón)
                  </h3>
                  <div className="divide-y divide-slate-800/80 rounded-2xl bg-slate-900/70 border border-slate-800 px-4">
                    {PATTERN_META.map(p => (
                      <div key={p.id} className="py-2.5 flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-200">{p.label}</span>
                        <span className="font-mono font-bold text-amber-300 tabular-nums">{p.multText}</span>
                      </div>
                    ))}
                  </div>
                </div>

                {recentHistory.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                      Tus Últimas Rondas Verificadas
                    </h3>
                    <div className="space-y-1.5">
                      {recentHistory.slice(0, 3).map(h => (
                        <div
                          key={h.id}
                          className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-[11px] font-mono tabular-nums"
                        >
                          <span className="text-slate-400">
                            {h.cardsCount}c · {h.revealedCount}/75 bolas
                          </span>
                          <span className={h.payoutCoins > 0 ? 'text-emerald-400 font-bold' : 'text-slate-500'}>
                            {h.payoutCoins > 0 ? `+${h.payoutCoins} mo` : `-${h.totalStake} mo`}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="p-3.5 rounded-2xl bg-emerald-950/25 border border-emerald-500/30 flex items-start gap-2.5 text-[11px] text-emerald-200">
                <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <span>
                  Sorteo protegido contra trampas: las bolas futuras nunca se envían al navegador y cada premio se valida en el servidor.
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ====================================================================
          STATE 2: PLAYING (Bombo en Vivo + Cartones + Rivales + Tablero 1-75)
         ==================================================================== */}
      {viewState === 'PLAYING' && (
        <div className="space-y-5">
          {/* Caller HUD + Controls */}
          <div className="p-5 rounded-3xl bg-slate-900 border border-slate-800 shadow-2xl flex flex-col lg:flex-row lg:items-center justify-between gap-5">
            <div className="flex flex-wrap items-center gap-4">
              {/* Current Ball Sphere */}
              <div className="flex items-center gap-3">
                {lastBall !== null ? (
                  <div
                    className={`w-16 h-16 rounded-full bg-gradient-to-br ${getBallBubbleClass(
                      lastBall
                    )} border-2 flex flex-col items-center justify-center shadow-xl transition-transform`}
                  >
                    <span className="text-[10px] font-black leading-none tracking-wider">
                      {getBallLetter(lastBall)}
                    </span>
                    <span className="text-2xl font-black font-mono tabular-nums leading-tight">
                      {lastBall}
                    </span>
                  </div>
                ) : (
                  <div className="w-16 h-16 rounded-full bg-slate-950 border-2 border-dashed border-slate-700 flex items-center justify-center text-xs font-bold text-slate-500">
                    LISTO
                  </div>
                )}

                <div>
                  <div className="text-xs font-bold text-slate-400 uppercase tracking-wider">
                    Bombo 75 Bolas · {revealedBalls.length}/75
                  </div>
                  <div className="text-lg font-extrabold text-slate-100 font-display">
                    {lastBall !== null ? `Última bola: ${getBallLetter(lastBall)}-${lastBall}` : 'Esperando primera bola'}
                  </div>
                  <div className="w-44 h-1.5 bg-slate-950 rounded-full overflow-hidden mt-1.5 border border-slate-800">
                    <div
                      className="h-full bg-gradient-to-r from-amber-500 to-emerald-400 transition-all duration-300"
                      style={{ width: `${Math.round((revealedBalls.length / 75) * 100)}%` }}
                    />
                  </div>
                </div>
              </div>

              {/* Previous 5 balls */}
              {previousBalls.length > 0 && (
                <div className="flex items-center gap-1.5 pl-2 border-l border-slate-800">
                  {previousBalls.map(b => (
                    <div
                      key={b}
                      className="w-10 h-10 rounded-full bg-slate-950 border border-slate-700 flex flex-col items-center justify-center text-[10px] font-mono tabular-nums text-slate-300"
                    >
                      <span className="text-[8px] text-slate-500 leading-none">{getBallLetter(b)}</span>
                      <span className="font-bold">{b}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Caller Action Controls */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleDrawBalls(1)}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs transition-transform active:scale-95 disabled:opacity-50"
              >
                Sacar 1 Bola
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleDrawBalls(3)}
                className="min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-bold text-xs transition-colors disabled:opacity-50"
              >
                Ráfaga x3
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsAutoCalling(v => !v);
                  soundFx.playClick();
                }}
                className={`min-h-[44px] px-3.5 py-2 rounded-xl font-bold text-xs border flex items-center gap-1.5 transition-colors ${
                  isAutoCalling
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                    : 'bg-slate-950 text-slate-400 border-slate-700'
                }`}
              >
                {isAutoCalling ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                <span>{isAutoCalling ? 'Auto-Bombo On' : 'Auto-Bombo Off'}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowMasterBoard(v => !v)}
                className="min-h-[44px] px-3 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-800 text-slate-300 text-xs font-semibold flex items-center gap-1.5"
              >
                <Grid className="w-3.5 h-3.5 text-cyan-400" />
                <span>Tablero 1-75</span>
              </button>
              <button
                type="button"
                onClick={() => void handleFinishEarly()}
                className="min-h-[44px] px-3.5 py-2 rounded-xl bg-rose-950/40 hover:bg-rose-900/50 border border-rose-500/40 text-rose-300 text-xs font-bold"
              >
                Terminar
              </button>
            </div>
          </div>

          {statusNotice && (
            <div className="p-3 rounded-2xl bg-amber-950/40 border border-amber-500/40 text-amber-200 text-xs flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
              <span>{statusNotice}</span>
            </div>
          )}

          {/* Claim Prize Bar */}
          <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-slate-300">
              <span className="font-bold text-slate-100">Cantar Premio en Tiempo Real:</span>{' '}
              <span className="text-slate-400">
                Premio acumulado en ronda:{' '}
                <strong className="text-emerald-400 font-mono tabular-nums">
                  +{totalPayoutCoins.toLocaleString()} mo
                </strong>
              </span>
            </div>

            <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2">
              {PATTERN_META.map(p => {
                const alreadyClaimed = claimedPatterns.some(c => c.pattern === p.id);
                const readyCardIdx = findEligibleCardForPattern(p.id);
                const isReady = !alreadyClaimed && readyCardIdx >= 0;

                return (
                  <button
                    key={p.id}
                    type="button"
                    disabled={alreadyClaimed || isBusy}
                    onClick={() => void handleClaimPattern(p.id)}
                    className={`min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-black border transition-all flex items-center justify-center gap-1.5 ${
                      alreadyClaimed
                        ? 'bg-emerald-950/50 text-emerald-300 border-emerald-600/50 cursor-default'
                        : isReady
                        ? 'bg-gradient-to-r from-amber-400 to-emerald-400 text-slate-950 border-white shadow-lg shadow-amber-500/20 hover:scale-[1.03] active:scale-95'
                        : 'bg-slate-950 text-slate-400 border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    {alreadyClaimed ? <Check className="w-3.5 h-3.5" /> : <Award className="w-3.5 h-3.5" />}
                    <span>
                      {alreadyClaimed ? `${p.label} Cobrado` : isReady ? `¡Cantar ${p.label}!` : p.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Competitive Rivals Progress Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {rivals.map(r => (
              <div
                key={r.id}
                className="p-3.5 rounded-2xl bg-slate-900 border border-slate-800 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-slate-200 truncate">
                    <Users className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                    <span className="truncate">{r.name}</span>
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    {r.blackoutDone
                      ? 'Cartón Lleno completado'
                      : r.lineDone
                      ? `Línea completada · Faltan ${r.blackoutRemaining} para Bingo`
                      : `A ${r.closestLineRemaining} bola(s) de Línea`}
                  </div>
                </div>
                <div className="text-right shrink-0 font-mono tabular-nums">
                  <div className="text-sm font-black text-cyan-300">{r.matchedCount}/25</div>
                  <div className="text-[10px] text-slate-500">{r.badge}</div>
                </div>
              </div>
            ))}
          </div>

          {/* Active Player Cards Grid */}
          <div
            className={`grid gap-5 ${
              cards.length === 1
                ? 'grid-cols-1 max-w-md mx-auto'
                : cards.length === 2
                ? 'grid-cols-1 lg:grid-cols-2'
                : 'grid-cols-1 md:grid-cols-2'
            }`}
          >
            {cards.map(card => {
              const activeSet = manualPrecisionMode ? daubedNumbers : calledSet;
              const matchedCount = card.grid
                .flat()
                .filter(n => n === 0 || activeSet.has(n)).length;

              return (
                <div
                  key={card.cardIndex}
                  className="p-4 sm:p-5 rounded-3xl bg-slate-900 border border-slate-800 shadow-xl space-y-3"
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-slate-200 font-display">
                      Cartón #{card.cardIndex + 1} ·{' '}
                      <span className="font-mono text-slate-400">{card.serial}</span>
                    </span>
                    <span className="font-mono font-bold text-amber-300 tabular-nums">
                      {matchedCount}/25 casillas
                    </span>
                  </div>

                  {/* B I N G O Headers */}
                  <div className="grid grid-cols-5 gap-1.5">
                    {BINGO_LETTERS.map(letter => (
                      <div
                        key={letter}
                        className={`h-9 rounded-lg border flex items-center justify-center font-black text-sm font-display ${LETTER_CLASSES[letter]}`}
                      >
                        {letter}
                      </div>
                    ))}
                  </div>

                  {/* 5x5 Number Grid (>= 44px touch targets) */}
                  <div className="grid grid-cols-5 gap-1.5">
                    {card.grid.map((row, rIdx) =>
                      row.map((num, cIdx) => {
                        const isFree = num === 0;
                        const isCalled = isFree || calledSet.has(num);
                        const isDaubed = isFree || activeSet.has(num);
                        const needsManualClick = manualPrecisionMode && isCalled && !isDaubed;

                        return (
                          <button
                            key={`${rIdx}-${cIdx}`}
                            type="button"
                            onClick={() => handleCellClick(num)}
                            aria-label={isFree ? 'Casilla Libre' : `Número ${num}`}
                            className={`relative min-h-[48px] sm:min-h-[52px] rounded-xl border font-mono font-extrabold text-base tabular-nums flex items-center justify-center transition-transform active:scale-95 ${
                              isFree
                                ? 'bg-amber-500/20 border-amber-400/60 text-amber-300'
                                : isDaubed
                                ? 'bg-emerald-500 text-slate-950 border-emerald-300 shadow-md shadow-emerald-500/20'
                                : needsManualClick
                                ? 'bg-slate-950 text-amber-300 border-amber-400 border-dashed hover:bg-amber-950/30'
                                : 'bg-slate-950 text-slate-200 border-slate-800 hover:border-slate-600'
                            }`}
                          >
                            {isFree ? (
                              <Star className="w-5 h-5 fill-amber-400 text-amber-300" />
                            ) : (
                              <span>{num}</span>
                            )}
                            {!isFree && isDaubed && (
                              <Check className="w-3.5 h-3.5 absolute top-1 right-1 text-slate-950 stroke-[3]" />
                            )}
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* 1-75 Master Caller Board */}
          {showMasterBoard && (
            <div className="p-4 sm:p-5 rounded-3xl bg-slate-900 border border-slate-800 space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-slate-200 uppercase tracking-wider">
                  Tablero Maestro 1–75
                </span>
                <span className="font-mono text-slate-400 tabular-nums">
                  {revealedBalls.length} cantadas · {75 - revealedBalls.length} restantes
                </span>
              </div>
              <div className="space-y-1.5">
                {BINGO_LETTERS.map((letter, rowIdx) => {
                  const start = rowIdx * 15 + 1;
                  return (
                    <div key={letter} className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                      <div
                        className={`w-8 h-8 rounded-lg border shrink-0 flex items-center justify-center font-black text-xs ${LETTER_CLASSES[letter]}`}
                      >
                        {letter}
                      </div>
                      <div className="grid grid-cols-15 gap-1 min-w-[460px] flex-1">
                        {Array.from({ length: 15 }, (_, offset) => {
                          const num = start + offset;
                          const hit = calledSet.has(num);
                          const isLatest = lastBall === num;
                          return (
                            <div
                              key={num}
                              className={`h-8 rounded-md flex items-center justify-center text-[11px] font-mono tabular-nums border transition-colors ${
                                isLatest
                                  ? 'bg-amber-400 text-slate-950 border-white font-black shadow'
                                  : hit
                                  ? 'bg-emerald-500/25 text-emerald-300 border-emerald-500/50 font-bold'
                                  : 'bg-slate-950 text-slate-600 border-slate-800/80'
                              }`}
                            >
                              {num}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ====================================================================
          STATE 3: ROUND_SUMMARY (Resumen Final & Prueba Criptográfica)
         ==================================================================== */}
      {viewState === 'ROUND_SUMMARY' && (
        <div className="max-w-2xl mx-auto p-6 sm:p-8 rounded-3xl bg-slate-900 border border-slate-800 shadow-2xl space-y-6">
          <div className="text-center space-y-2">
            <div className="w-16 h-16 mx-auto rounded-2xl bg-amber-500/15 border border-amber-500/40 flex items-center justify-center text-amber-400">
              <Trophy className="w-8 h-8" />
            </div>
            <h2 className="text-2xl font-extrabold text-slate-100 font-display">
              {totalPayoutCoins > 0 ? '¡Ronda de Bingo Completada!' : 'Fin de Ronda Bingo 75'}
            </h2>
            <p className="text-xs text-slate-400">
              Se cantaron {revealedBalls.length} de 75 bolas · Ronda #{roundId.slice(-8)}
            </p>
          </div>

          <div className="grid grid-cols-3 gap-3 text-center">
            <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800">
              <div className="text-[11px] text-slate-400">Invertido</div>
              <div className="text-lg font-black text-slate-200 font-mono tabular-nums mt-0.5">
                {totalStake.toLocaleString()} mo
              </div>
            </div>
            <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800">
              <div className="text-[11px] text-slate-400">Premio Total</div>
              <div className="text-lg font-black text-emerald-400 font-mono tabular-nums mt-0.5">
                +{totalPayoutCoins.toLocaleString()} mo
              </div>
            </div>
            <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800">
              <div className="text-[11px] text-slate-400">Balance Neto</div>
              <div
                className={`text-lg font-black font-mono tabular-nums mt-0.5 ${
                  totalPayoutCoins - totalStake >= 0 ? 'text-amber-300' : 'text-rose-400'
                }`}
              >
                {totalPayoutCoins - totalStake >= 0 ? '+' : ''}
                {(totalPayoutCoins - totalStake).toLocaleString()} mo
              </div>
            </div>
          </div>

          {claimedPatterns.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-400">
                Premios Validados en Servidor
              </div>
              <div className="space-y-2">
                {claimedPatterns.map((c, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between px-4 py-2.5 rounded-xl bg-emerald-950/25 border border-emerald-500/30 text-xs"
                  >
                    <span className="font-bold text-emerald-200">
                      {c.rankBonusLabel} (Cartón #{c.cardIndex + 1} · Bola {c.ballNumberAtClaim})
                    </span>
                    <span className="font-mono font-black text-emerald-300 tabular-nums">
                      +{c.payoutCoins.toLocaleString()} mo
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Provably Fair Proof */}
          <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 space-y-1.5 text-[11px] font-mono">
            <div className="text-emerald-400 font-bold flex items-center gap-1.5 font-sans text-xs">
              <ShieldCheck className="w-4 h-4" />
              <span>Verificación Criptográfica de Sorteo</span>
            </div>
            <div className="text-slate-400 truncate">Commit SHA-256: {roundHash}</div>
            {seedReveal && <div className="text-slate-400 truncate">Semilla Revelada: {seedReveal}</div>}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => void handleStartRound()}
              className="min-h-[46px] px-5 py-3 rounded-2xl bg-gradient-to-r from-amber-500 to-amber-400 hover:from-amber-400 text-slate-950 font-black text-xs flex items-center justify-center gap-2 transition-transform active:scale-95"
            >
              <Play className="w-4 h-4 fill-slate-950" />
              <span>Repetir Misma Apuesta ({totalStake} mo)</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setViewState('TITLE_MENU');
                soundFx.playClick();
              }}
              className="min-h-[46px] px-5 py-3 rounded-2xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs flex items-center justify-center gap-2"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Cambiar Cartones / Apuesta</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
