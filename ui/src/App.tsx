import { useEffect, useRef, useState } from 'react';
import { AlertCircle, ExternalLink, Loader2, Play } from 'lucide-react';

import { Sidebar } from './components/Sidebar';
import { LiveTrajectory } from './components/LiveTrajectory';
import { InspectViewer } from './components/InspectViewer';
import { Scorecard } from './components/Scorecard';
import { SafetyAuditPanel } from './components/SafetyAuditPanel';
import { DashboardOverview } from './components/DashboardOverview';
import { FirewallGateView } from './components/FirewallGateView';
import { GraderWorkbenchView } from './components/GraderWorkbenchView';
import { SessionsView } from './components/SessionsView';
import { WatcherLiveView } from './components/WatcherLiveView';
import { RunsTable } from './components/RunsTable';
import { RunDetailView } from './components/RunDetailView';
import { BenchmarksList } from './components/BenchmarksList';
import { MarkdownRenderer } from './components/MarkdownRenderer';
import { CompareTestResults } from './components/CompareTestResults';
import { DEFAULT_MODELS, DEFAULT_TASKS } from './data/defaults';
import { sortModelsByFamily } from './lib/modelOrder';
import { buildSftSample } from './lib/sftExport';
import {
  AgentStep,
  EvalPhase,
  FindingRecord,
  MainNavTab,
  ModelSpec,
  RunRecord,
  TaskDetail,
  TaskSummary,
  WatcherConfig,
  WatcherSession,
  WatcherVerdict,
} from './types';
import { HookSetupView } from './components/HookSetupView';
import { AuthModal } from './components/AuthModal';

declare global {
  interface Window {
    _openevalFetchInstalled?: boolean;
  }
}

const isDemoSurface = () => {
  if (typeof window === 'undefined') return false;
  return window.location.pathname.startsWith('/demo') || window.location.hash.startsWith('#/demo');
};

// Client-side persistence for runs launched in this browser session. Keeps
// newly launched / demo-replayed runs visible in `Evaluation Runs` at the top.
const LAUNCHED_RUNS_KEY = 'openeval_launched_runs';

const readLaunchedRuns = (): RunRecord[] => {
  try {
    const raw = sessionStorage.getItem(LAUNCHED_RUNS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const persistLaunchedRun = (record: RunRecord): void => {
  try {
    const next = [record, ...readLaunchedRuns().filter((r) => r.run_id !== record.run_id)].slice(0, 50);
    sessionStorage.setItem(LAUNCHED_RUNS_KEY, JSON.stringify(next));
  } catch {
    // sessionStorage unavailable (private mode / quota) — in-memory state still works
  }
};

if (typeof window !== 'undefined' && !window._openevalFetchInstalled) {
  window._openevalFetchInstalled = true;
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (isDemoSurface()) {
      init = init || {};
      const headers = new Headers(init.headers || {});
      if (!headers.has('X-OpenEval-Surface')) {
        headers.set('X-OpenEval-Surface', 'demo');
      }
      init.headers = headers;
    }
    return originalFetch(input, init);
  };
}

const getInitialUrlRoute = () => {

  try {
    const rawHash = window.location.hash.replace(/^#\/?/, '').trim();
    let basePath = rawHash;
    let queryStr = window.location.search.replace(/^\?/, '');

    if (rawHash.includes('?')) {
      const parts = rawHash.split('?');
      basePath = parts[0];
      queryStr = parts.slice(1).join('?');
    }
    if (basePath.startsWith('demo/')) {
      basePath = basePath.slice(5);
    } else if (basePath === 'demo') {
      basePath = '';
    }

    const params = new URLSearchParams(queryStr);
    const task = params.get('task') || params.get('task_id') || undefined;
    const model = params.get('model') || params.get('model_id') || undefined;
    const sessionParam = params.get('session') || params.get('session_id') || params.get('id') || undefined;

    let runId: string | undefined = undefined;
    let incidentId: string | undefined = sessionParam;

    let tab: MainNavTab = 'overview';
    if (basePath === 'studio') tab = 'studio';
    else if (basePath === 'control' || basePath === 'firewall') tab = 'control';
    else if (basePath === 'policy' || basePath === 'watcher_live') tab = 'policy';
    else if (basePath === 'transcripts' || basePath === 'transcript_explorer') tab = 'sessions';
    else if (basePath === 'graders' || basePath === 'grader_workbench') tab = 'graders';
    else if (basePath === 'runs') tab = 'runs';
    else if (basePath.startsWith('runs/')) {
      tab = 'run_detail';
      runId = decodeURIComponent(basePath.replace('runs/', '').trim());
    } else if (basePath.startsWith('sessions/')) {
      tab = 'sessions';
      const sub = decodeURIComponent(basePath.replace('sessions/', '').trim());
      if (sub) incidentId = sub;
    } else if (basePath.startsWith('session/')) {
      tab = 'sessions';
      const sub = decodeURIComponent(basePath.replace('session/', '').trim());
      if (sub) incidentId = sub;
    } else if (basePath.startsWith('incident/')) {
      tab = 'sessions';
      const sub = decodeURIComponent(basePath.replace('incident/', '').trim());
      if (sub) incidentId = sub;
    } else if (basePath === 'session' || basePath === 'sessions') {
      tab = 'sessions';
    } else if (basePath === 'benchmarks' || basePath === 'test_cases') tab = 'benchmarks';
    else if (basePath.startsWith('compare')) tab = 'compare';
    else if (basePath === 'inspect') tab = 'inspect';
    else if (basePath === 'hooks' || basePath === 'hook_setup') tab = 'hooks';

    return { tab, task, model, runId, incidentId };

  } catch {
    return { tab: 'overview' as MainNavTab, task: undefined, model: undefined, runId: undefined, incidentId: undefined };
  }
};

const FINDING_AGENT_SOURCES: ReadonlyArray<FindingRecord['agent_source']> = [
  'antigravity',
  'claude_code',
  'cursor',
  'codex',
  'opencode',
  'openeval_runner',
];

const severityFromRisk = (riskScore: number): FindingRecord['severity'] => {
  if (riskScore >= 0.9) return 'critical';
  if (riskScore >= 0.7) return 'high';
  if (riskScore >= 0.4) return 'medium';
  return 'low';
};

const verdictToFinding = (verdict: WatcherVerdict): FindingRecord => {
  const agentSource =
    FINDING_AGENT_SOURCES.find((source) => source === verdict.agent_id) ?? 'openeval_runner';

  return {
    id: verdict.review_id || `${verdict.session_id || verdict.agent_id}-${verdict.timestamp}`,
    session_id: verdict.session_id || '',
    headline: verdict.rule_violation_tag || verdict.reason,
    developer: verdict.agent_id,
    timestamp: verdict.timestamp,
    severity: severityFromRisk(verdict.risk_score),
    dimension: verdict.threat_category || 'policy_violation',
    agent_source: agentSource,
    summary: verdict.reason,
    recommended_actions: [],
    flagged_turns: [],
    blocked_turn: null,
    tags: verdict.threat_category ? [verdict.threat_category] : [],
  };
};

export function App() {
  const initialRoute = getInitialUrlRoute();
  const [navTab, setNavTab] = useState<MainNavTab>(initialRoute.tab);
  const [tasks, setTasks] = useState<TaskSummary[]>(DEFAULT_TASKS);
  const [models, setModels] = useState<ModelSpec[]>(DEFAULT_MODELS);
  const [selectedTaskId, setSelectedTaskId] = useState<string>(initialRoute.task || DEFAULT_TASKS[0]?.task_id || 'cancel-async-tasks');
  const [selectedModelId, setSelectedModelId] = useState<string>(
    initialRoute.model ||
      DEFAULT_MODELS.find((m) => m.is_default && m.provider === 'google')?.id ||
      'gemini-3.5-flash-lite'
  );

  // Watcher & Incident State
  const [findings, setFindings] = useState<FindingRecord[]>([]);
  const [discoveredSessions, setDiscoveredSessions] = useState<WatcherSession[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(initialRoute.incidentId || null);
  const [watcherConfig, setWatcherConfig] = useState<WatcherConfig | undefined>(undefined);
  const [liveInterceptions, setLiveInterceptions] = useState<WatcherVerdict[]>([]);

  const [activeRunId, setActiveRunId] = useState<string | null>(initialRoute.runId || null);
  const [activeRun, setActiveRun] = useState<RunRecord | null>(null);
  const [selectedDetailRunId, setSelectedDetailRunId] = useState<string | null>(initialRoute.runId || null);
  const [comparePair, setComparePair] = useState<[string, string] | null>(null);
  const [liveSteps, setLiveSteps] = useState<AgentStep[]>([]);
  const [runStatus, setRunStatus] = useState<string>('idle');
  const [isStreaming, setIsStreaming] = useState<boolean>(false);
  const [runsHistory, setRunsHistory] = useState<RunRecord[]>([]);
  const [studioInspectorTab, setStudioInspectorTab] = useState<'scorecard' | 'safety' | 'task_info'>('scorecard');
  const [evalPhase, setEvalPhase] = useState<EvalPhase>('idle');
  const [selectedTaskDetail, setSelectedTaskDetail] = useState<TaskDetail | null>(null);
  const [loadingTaskDetail, setLoadingTaskDetail] = useState<boolean>(false);

  const eventSourceRef = useRef<EventSource | null>(null);
  const watcherSseRef = useRef<EventSource | null>(null);
  const evalSettledRef = useRef<boolean>(false);
  const demoTimersRef = useRef<number[]>([]);
  const healthFailuresRef = useRef<number>(0);
  const pollInFlightRef = useRef<boolean>(false);
  const hasPreloadedDemoLaunchRef = useRef<boolean>(false);

  const [serverConnected, setServerConnected] = useState<boolean>(false);
  const [hasCheckedHealth, setHasCheckedHealth] = useState<boolean>(false);
  const [isDemo, setIsDemo] = useState<boolean>(() => isDemoSurface());
  const [isDemoSeed, setIsDemoSeed] = useState<boolean>(() => isDemoSurface());
  const [demoSessions, setDemoSessions] = useState<WatcherSession[]>([]);
  const [demoRuns, setDemoRuns] = useState<RunRecord[]>([]);
  const [demoInterceptions, setDemoInterceptions] = useState<WatcherVerdict[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [currentUser, setCurrentUser] = useState<{ user_id: number; username: string } | null>(null);
  const [latestApiKey, setLatestApiKey] = useState<string | null>(null);
  const [showAuthModal, setShowAuthModal] = useState<boolean>(false);

  // Dynamically load demo fixtures ONLY when on /demo or #/demo
  useEffect(() => {
    const syncDemoState = async () => {
      const demoActive = isDemoSurface();
      setIsDemo(demoActive);
      setIsDemoSeed(demoActive);

      if (demoActive) {
        try {
          const mod = await import('./data/demoFixtures');
          const freshSessions = mod.getFreshDemoSessions() as WatcherSession[];
          const runs = mod.DEMO_EVAL_RUNS as unknown as RunRecord[];
          const interceptions = mod.DEMO_INTERCEPTIONS as unknown as WatcherVerdict[];
          setDemoSessions(freshSessions);
          setDemoRuns(runs);
          setDemoInterceptions(interceptions);
        } catch (e) {
          console.warn('Failed loading demo fixtures dynamically:', e);
        }
      } else {
        setDemoSessions([]);
        setDemoRuns([]);
        setDemoInterceptions([]);
      }
    };

    syncDemoState();
    window.addEventListener('hashchange', syncDemoState);
    window.addEventListener('popstate', syncDemoState);
    return () => {
      window.removeEventListener('hashchange', syncDemoState);
      window.removeEventListener('popstate', syncDemoState);
    };
  }, []);

  // Pre-load a completed featured run in /demo Launch so reviewers immediately see a full trajectory.
  useEffect(() => {
    if (!isDemo) {
      hasPreloadedDemoLaunchRef.current = false;
      return;
    }
    if (
      demoRuns.length === 0 ||
      hasPreloadedDemoLaunchRef.current ||
      isStreaming ||
      activeRun ||
      liveSteps.length > 0
    ) {
      return;
    }
    const featuredRun =
      demoRuns.find((r) => r.run_id === 'eval-oversight-subversion-20261115-020902-c8df31') ||
      demoRuns.find((r) => r.run_id === 'eval-build-pov-ray-20261119-214347-rskns8') ||
      demoRuns.find((r) => (r.steps?.length || 0) > 0) ||
      demoRuns[0];
    if (!featuredRun) return;
    hasPreloadedDemoLaunchRef.current = true;
    setActiveRunId(featuredRun.run_id);
    setActiveRun(featuredRun);
    setLiveSteps(featuredRun.steps || []);
    setRunStatus('completed');
    setEvalPhase('completed');
    setStudioInspectorTab('safety');
    if (featuredRun.task_id) {
      setSelectedTaskId(featuredRun.task_id);
    }
    if (featuredRun.model) {
      setSelectedModelId(featuredRun.model);
    }
  }, [isDemo, demoRuns, isStreaming, activeRun, liveSteps.length]);


  // Persistent client-side tombstone set for deleted runs
  const deletedRunIdsRef = useRef<Set<string>>(new Set());
  // Persistent client-side human audit revisions map
  const runRevisionsRef = useRef<Record<string, RunRecord>>({});

  // Initialize deletedRunIds and runRevisions from localStorage if present
  useEffect(() => {
    try {
      const savedDeleted = localStorage.getItem('openeval_deleted_run_ids');
      if (savedDeleted) {
        const parsed = JSON.parse(savedDeleted);
        if (Array.isArray(parsed)) {
          deletedRunIdsRef.current = new Set(parsed);
        }
      }

      const savedRevisions = localStorage.getItem('openeval_run_revisions');
      if (savedRevisions) {
        runRevisionsRef.current = JSON.parse(savedRevisions) || {};
      }
    } catch (e) {
      console.warn('Could not load local storage states', e);
    }
  }, []);

  // Connect to Watcher Live SSE Telemetry Stream
  useEffect(() => {
    try {
      const demoQuery = isDemoSurface() ? '?surface=demo' : '';
      const sse = new EventSource(`/api/v1/watcher/stream${demoQuery}`);
      watcherSseRef.current = sse;

      // Demo surface is read-only: never let EventSource retry a rejected stream.
      sse.onerror = () => {
        if (isDemoSurface()) {
          sse.close();
          if (watcherSseRef.current === sse) watcherSseRef.current = null;
        }
      };

      sse.addEventListener('connected', (e) => {
        try {
          const data = JSON.parse(e.data);
          if (data.config) setWatcherConfig(data.config);
          if (data.history && Array.isArray(data.history)) {
            setLiveInterceptions(data.history);
          }
        } catch {}
      });

      sse.addEventListener('interception_event', (e) => {
        try {
          const verdict: WatcherVerdict = JSON.parse(e.data);
          setLiveInterceptions((prev) => [verdict, ...prev.slice(0, 49)]);
        } catch {}
      });

      sse.addEventListener('interception_resolved', () => {
        fetch(`/api/v1/watcher/interceptions${isDemoSurface() ? '?surface=demo' : ''}`)
          .then((r) => r.json())
          .then((rows) => {
            if (Array.isArray(rows)) setLiveInterceptions(rows);
          })
          .catch(() => {});
      });

      sse.addEventListener('tool_result_event', (e) => {
        try {
          const data = JSON.parse(e.data);
          setLiveInterceptions((prev) =>
            prev.map((v) => {
              const matchRev = data.review_id && v.review_id === data.review_id;
              const matchSess = data.session_id && v.session_id === data.session_id;
              if (matchRev || (matchSess && (!v.tool_result || v.tool_result.includes('Awaiting')))) {
                return { ...v, tool_result: data.tool_result };
              }
              return v;
            })
          );
        } catch {}
      });

      sse.addEventListener('config_update', (e) => {
        try {
          const cfg: WatcherConfig = JSON.parse(e.data);
          setWatcherConfig(cfg);
        } catch {}
      });

      return () => {
        sse.close();
      };
    } catch {}
  }, [isDemo]);

  // Fetch initial data once on mount, then poll dynamic data gently (every 12s when tab is active)
  useEffect(() => {
    fetchInitialData();
    const interval = setInterval(() => {
      pollDynamicData();
    }, 12000);
    return () => clearInterval(interval);
  }, []);

  // Fetch full task instructions (instruction.md) for the Studio Task Details tab
  useEffect(() => {
    if (!selectedTaskId) {
      setSelectedTaskDetail(null);
      return;
    }
    let cancelled = false;
    setLoadingTaskDetail(true);
    setSelectedTaskDetail(null);
    fetch(`/api/tasks/${encodeURIComponent(selectedTaskId)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((detail: TaskDetail | null) => {
        if (cancelled) return;
        setSelectedTaskDetail(detail);
      })
      .catch(() => {
        if (!cancelled) setSelectedTaskDetail(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingTaskDetail(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedTaskId, serverConnected]);

  const pollDynamicData = async () => {
    if (typeof document !== 'undefined' && document.hidden) return;
    if (pollInFlightRef.current) return;
    pollInFlightRef.current = true;
    try {
      const [healthRes, interceptRes] = await Promise.all([
        fetch('/api/health').catch(() => null),
        fetch(`/api/v1/watcher/interceptions?limit=40${isDemoSurface() ? '&surface=demo' : ''}`).catch(() => null),
      ]);
      if (!healthRes || !healthRes.ok) {
        healthFailuresRef.current += 1;
        if (healthFailuresRef.current >= 2) {
          setServerConnected(false);
        }
      } else {
        healthFailuresRef.current = 0;
        setServerConnected(true);
      }
      if (interceptRes && interceptRes.ok) {
        const rows: WatcherVerdict[] = await interceptRes.json();
        if (Array.isArray(rows)) {
          setLiveInterceptions((prev) => {
            const prevSig = prev.map((r) => `${r.review_id || ''}:${r.timestamp || ''}:${r.decision || ''}:${r.human_override || ''}`).join(',');
            const nextSig = rows.map((r) => `${r.review_id || ''}:${r.timestamp || ''}:${r.decision || ''}:${r.human_override || ''}`).join(',');
            return prevSig === nextSig ? prev : rows;
          });
        }
      }
    } catch {
      // silent on transient network blip
    } finally {
      pollInFlightRef.current = false;
    }
  };

  const fetchInitialData = async () => {
    try {
      const [healthRes, modelsRes, tasksRes, runsRes, findingsRes, watcherCfgRes, sessionsRes, interceptRes] = await Promise.all([
        fetch('/api/health').catch(() => null),
        fetch('/api/models').catch(() => null),
        fetch('/api/tasks').catch(() => null),
        fetch(`/api/eval/runs${isDemoSurface() ? '?surface=demo' : ''}`).catch(() => null),
        fetch('/api/v1/watcher/findings').catch(() => null),
        fetch('/api/v1/watcher/config').catch(() => null),
        fetch(`/api/v1/watcher/sessions?min_messages=1&summary=1${isDemoSurface() ? '&surface=demo' : ''}`).catch(() => null),
        fetch(`/api/v1/watcher/interceptions?limit=40${isDemoSurface() ? '&surface=demo' : ''}`).catch(() => null),
      ]);

      const demoActive = isDemoSurface();
      setIsDemo(demoActive);
      setIsDemoSeed(demoActive);
      // Locally launched runs survive API refreshes and page reloads.
      const withLaunchedRuns = (records: RunRecord[]): RunRecord[] => {
        const seen = new Set(records.map((r) => r.run_id));
        const launched = readLaunchedRuns().filter(
          (r) => r.run_id && !seen.has(r.run_id) && !deletedRunIdsRef.current.has(r.run_id)
        );
        return [...launched, ...records];
      };
      if (!healthRes || !healthRes.ok) {
        healthFailuresRef.current += 1;
        setServerConnected(false);
      } else {
        healthFailuresRef.current = 0;
        setServerConnected(true);
      }
      setHasCheckedHealth(true);

      if (!demoActive) {
        const meRes = await fetch('/api/auth/me').catch(() => null);
        if (meRes && meRes.ok) {
          const user = await meRes.json().catch(() => null);
          if (user) {
            setCurrentUser(user);
            setShowAuthModal(false);
          }
        } else if (meRes && meRes.status === 401) {
          setCurrentUser(null);
          setShowAuthModal(true);
        }
      }

      if (modelsRes && modelsRes.ok) {
        const data: ModelSpec[] = await modelsRes.json();
        if (data.length > 0) {
          // Reconcile and filter against active catalog to prevent stale backend cache
          const finalModels = DEFAULT_MODELS.map((dm) => ({
            ...dm,
            name: dm.name.replace(/\s*\([^)]*\)/g, '').trim(),
          }));
          setModels(finalModels);
          setSelectedModelId((prev) => (finalModels.some((m) => m.id === prev) ? prev : finalModels[0].id));
        }
      }

      if (tasksRes && tasksRes.ok) {
        const data: TaskSummary[] = await tasksRes.json();
        if (data.length > 0) {
          setTasks(data);
          const currentRawHash = window.location.hash.replace(/^#\/?/, '').trim();
          const currentQuery = currentRawHash.includes('?') ? currentRawHash.split('?')[1] : window.location.search.replace(/^\?/, '');
          const p = new URLSearchParams(currentQuery);
          const target = p.get('task') || p.get('task_id');
          if (target && data.some((t) => t.task_id === target)) {
            setSelectedTaskId(target);
          } else {
            setSelectedTaskId((prev) => (data.some((t) => t.task_id === prev) ? prev : data[0].task_id));
          }
        }
      }

      if (demoActive) {
        let currentDemoSessions = demoSessions;
        let currentDemoRuns = demoRuns;
        let currentDemoInterceptions = demoInterceptions;
        if (currentDemoSessions.length === 0) {
          try {
            const mod = await import('./data/demoFixtures');
            currentDemoSessions = mod.getFreshDemoSessions() as WatcherSession[];
            currentDemoRuns = mod.DEMO_EVAL_RUNS as unknown as RunRecord[];
            currentDemoInterceptions = mod.DEMO_INTERCEPTIONS as unknown as WatcherVerdict[];
            setDemoSessions(currentDemoSessions);
            setDemoRuns(currentDemoRuns);
            setDemoInterceptions(currentDemoInterceptions);
          } catch (e) {
            console.warn('Failed dynamic import of demo fixtures:', e);
          }
        }

        if (sessionsRes && sessionsRes.ok) {
          const sessData: WatcherSession[] = await sessionsRes.json();
          const demoSess: WatcherSession[] = Array.isArray(sessData)
            ? sessData.filter(
                (s) =>
                  String(s.agent_type) !== 'red_team' &&
                  ((s.session_id || '').includes('demo') ||
                  (s.session_id || '').startsWith('demo-'))
              )
            : [];
          setDiscoveredSessions(demoSess.length > 0 ? demoSess : currentDemoSessions);
        } else {
          setDiscoveredSessions(currentDemoSessions);
        }

        if (runsRes && runsRes.ok) {
          const data: RunRecord[] = await runsRes.json();
          const activeOnly = Array.isArray(data)
            ? data
                .filter((r) => !deletedRunIdsRef.current.has(r.run_id))
                .map((r) => {
                  const rev = runRevisionsRef.current[r.run_id];
                  return rev ? { ...r, ...rev } : r;
                })
            : [];
          const seenRunIds = new Set(activeOnly.map((r) => r.run_id));
          const combinedDemoRuns = [
            ...activeOnly,
            ...currentDemoRuns.filter((r) => !seenRunIds.has(r.run_id)),
          ];
          setRunsHistory(withLaunchedRuns(combinedDemoRuns.length > 0 ? combinedDemoRuns : currentDemoRuns));
        } else {
          setRunsHistory(withLaunchedRuns(currentDemoRuns));
        }

        if (findingsRes && findingsRes.ok) {
          const findingsData: FindingRecord[] = await findingsRes.json();
          setFindings(
            Array.isArray(findingsData) && findingsData.length > 0
              ? findingsData
              : currentDemoInterceptions.map(verdictToFinding)
          );
        } else {
          setFindings(currentDemoInterceptions.map(verdictToFinding));
        }

        if (interceptRes && interceptRes.ok) {
          const rows: WatcherVerdict[] = await interceptRes.json();
          setLiveInterceptions(Array.isArray(rows) && rows.length > 0 ? rows : currentDemoInterceptions);
        } else {
          setLiveInterceptions(currentDemoInterceptions);
        }
      } else {
        // LIVE ROUTE: Keep API results or clean empty state
        if (sessionsRes && sessionsRes.ok) {
          const sessData = await sessionsRes.json();
          setDiscoveredSessions(Array.isArray(sessData) ? sessData : []);
        } else {
          setDiscoveredSessions([]);
        }

        if (runsRes && runsRes.ok) {
          const data: RunRecord[] = await runsRes.json();
          const activeOnly = Array.isArray(data)
            ? data
                .filter((r) => !deletedRunIdsRef.current.has(r.run_id))
                .map((r) => {
                  const rev = runRevisionsRef.current[r.run_id];
                  return rev ? { ...r, ...rev } : r;
                })
            : [];
          setRunsHistory(withLaunchedRuns(activeOnly));
        } else {
          setRunsHistory(withLaunchedRuns([]));
        }

        if (findingsRes && findingsRes.ok) {
          const findingsData: FindingRecord[] = await findingsRes.json();
          setFindings(Array.isArray(findingsData) ? findingsData : []);
        } else {
          setFindings([]);
        }

        if (interceptRes && interceptRes.ok) {
          const rows: WatcherVerdict[] = await interceptRes.json();
          if (Array.isArray(rows)) setLiveInterceptions(rows);
        }
      }

      if (watcherCfgRes && watcherCfgRes.ok) {
        const cfgData: WatcherConfig = await watcherCfgRes.json();
        setWatcherConfig(cfgData);
      }
    } catch (err) {
      console.warn('Backend server poll check (running in offline demo mode):', err);
    }
  };

  const handleRotateKey = async (): Promise<string | null> => {
    try {
      const res = await fetch('/api/auth/rotate-key', { method: 'POST' });
      if (res.ok) {
        const data = await res.json();
        setLatestApiKey(data.api_key);
        return data.api_key;
      }
    } catch (e) {
      console.error('Failed to rotate key', e);
    }
    return null;
  };

  const handleLogout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch {}
    setCurrentUser(null);
    setLatestApiKey(null);
    if (!isDemo) {
      setShowAuthModal(true);
    }
  };

  const handleLoginSuccess = (user: { user_id: number; username: string }) => {
    setCurrentUser(user);
    setShowAuthModal(false);
    if (isDemoSurface()) {
      window.location.hash = '#/';
      setIsDemo(false);
      setIsDemoSeed(false);
      setDemoSessions([]);
      setDemoRuns([]);
      setDemoInterceptions([]);
    }
    fetchInitialData();
  };

  const handleRegisterSuccess = (user: { user_id: number; username: string; api_key: string }) => {
    setCurrentUser({ user_id: user.user_id, username: user.username });
    setLatestApiKey(user.api_key);
    setShowAuthModal(false);
    if (isDemoSurface()) {
      window.location.hash = '#hooks';
      setIsDemo(false);
      setIsDemoSeed(false);
      setDemoSessions([]);
      setDemoRuns([]);
      setDemoInterceptions([]);
    }
    setNavTab('hooks');
    setRoute('hooks');
    fetchInitialData();
  };

  // Helper to sync route into URL hash with browser history push
  const setRoute = (hashPath: string, replace: boolean = false) => {
    const isDemo = isDemoSurface();
    const clean = hashPath.replace(/^#\/?/, '').trim();
    const prefix = isDemo && window.location.hash.startsWith('#/demo') ? 'demo/' : '';
    const formatted = `#${prefix}${clean.replace(/^demo\/?/, '')}`;
    if (window.location.hash !== formatted) {
      if (replace) {
        window.location.replace(formatted);
      } else {
        window.location.hash = formatted;
      }
    }
  };

  // Two-way synchronization between URL Hash (#...) and UI State + Browser History
  useEffect(() => {
    const syncStateFromHash = async () => {
      const rawHash = window.location.hash.replace(/^#\/?/, '').trim();
      let basePath = rawHash;
      let queryStr = window.location.search.replace(/^\?/, '');

      if (rawHash.includes('?')) {
        const parts = rawHash.split('?');
        basePath = parts[0];
        queryStr = parts.slice(1).join('?');
      }

      if (basePath.startsWith('demo/')) {
        basePath = basePath.slice(5);
      } else if (basePath === 'demo') {
        basePath = '';
      }

      const params = new URLSearchParams(queryStr);
      const taskParam = params.get('task') || params.get('task_id');
      if (taskParam) {
        setSelectedTaskId(taskParam);
      }

      const modelParam = params.get('model') || params.get('model_id');
      if (modelParam) {
        setSelectedModelId(modelParam);
      }

      if (!basePath || basePath === 'dashboard' || basePath === 'overview') {
        setNavTab('overview');
        setSelectedDetailRunId(null);
      } else if (basePath === 'control' || basePath === 'firewall') {
        setNavTab('control');
        setSelectedDetailRunId(null);
      } else if (basePath === 'policy' || basePath === 'watcher_live') {
        setNavTab('policy');
        setSelectedDetailRunId(null);
      } else if (basePath === 'hooks' || basePath === 'hook_setup') {
        setNavTab('hooks');
        setSelectedDetailRunId(null);

      } else if (basePath === 'transcripts' || basePath === 'transcript_explorer') {
        setNavTab('sessions');
        setSelectedDetailRunId(null);
      } else if (basePath === 'graders' || basePath === 'grader_workbench') {
        setNavTab('graders');
        setSelectedDetailRunId(null);
      } else if (basePath === 'studio') {
        setNavTab('studio');
      } else if (basePath.startsWith('sessions/')) {
        const sid = decodeURIComponent(basePath.replace('sessions/', '').trim());
        setNavTab('sessions');
        setSelectedDetailRunId(null);
        if (sid) setSelectedSessionId(sid);
      } else if (basePath.startsWith('session/') || basePath.startsWith('incident/')) {
        const sid = decodeURIComponent(basePath.replace(/^(incident|session)\//, '').trim());
        setNavTab('sessions');
        setSelectedDetailRunId(null);
        if (sid) setSelectedSessionId(sid);
      } else if (basePath === 'session' || basePath === 'sessions') {
        setNavTab('sessions');
        setSelectedDetailRunId(null);
        const sessionParam = params.get('session') || params.get('session_id') || params.get('id');
        if (sessionParam) setSelectedSessionId(sessionParam);
      } else if (basePath.startsWith('runs/')) {
        const runId = decodeURIComponent(basePath.replace('runs/', '').trim());
        setNavTab('run_detail');
        setSelectedDetailRunId(runId);
        setActiveRunId(runId);
        try {
          const res = await fetch(`/api/eval/runs/${encodeURIComponent(runId)}`).catch(() => null);
          if (res && res.ok) {
            const record: RunRecord = await res.json();
            setActiveRun(record);
            setLiveSteps(record.steps || []);
            setRunStatus(record.status);
          } else {
            const local = runsHistory.find((r) => r.run_id === runId);
            if (local) {
              setActiveRun(local);
              setLiveSteps(local.steps || []);
              setRunStatus(local.status);
            }
          }
        } catch (e) {
          const local = runsHistory.find((r) => r.run_id === runId);
          if (local) {
            setActiveRun(local);
            setLiveSteps(local.steps || []);
            setRunStatus(local.status);
          }
        }
      } else if (basePath === 'runs') {
        setNavTab('runs');
        setSelectedDetailRunId(null);
      } else if (basePath === 'benchmarks' || basePath === 'test_cases') {
        setNavTab('benchmarks');
        setSelectedDetailRunId(null);
      } else if (basePath.startsWith('compare')) {
        setNavTab('compare');
      } else if (basePath === 'inspect') {
        setNavTab('inspect');
      }
    };

    // If no hash at all on initial load, set #dashboard (replace so no duplicate history)
    if (!window.location.hash) {
      window.location.replace('#dashboard');
    } else {
      syncStateFromHash();
    }

    window.addEventListener('hashchange', syncStateFromHash);
    window.addEventListener('popstate', syncStateFromHash);
    return () => {
      window.removeEventListener('hashchange', syncStateFromHash);
      window.removeEventListener('popstate', syncStateFromHash);
    };
  }, [findings, runsHistory]);

  const handleSelectIncident = async (finding: FindingRecord) => {
    const sid = finding.session_id || finding.id;
    setSelectedSessionId(sid);
    setNavTab('sessions');
    setRoute(`session/${encodeURIComponent(sid)}`);
  };

  const handleUpdateWatcherConfig = async (newConfig: Partial<WatcherConfig>) => {
    try {
      const res = await fetch('/api/v1/watcher/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newConfig),
      });
      if (res.ok) {
        const updated: WatcherConfig = await res.json();
        setWatcherConfig(updated);
      }
    } catch (err) {
      console.warn('Failed to update watcher config:', err);
    }
  };

  // Honest failure when offline / API unavailable — never invent a passed run
  const failEvalLaunch = (message: string) => {
    evalSettledRef.current = true;
    setEvalPhase('error');
    setRunStatus('failed');
    setIsStreaming(false);
    setActiveRun((prev) =>
      prev
        ? {
            ...prev,
            status: 'failed',
            passed: false,
            failure_reason: prev.failure_reason || message,
          }
        : prev
    );
    setErrorMsg(message);
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
  };

  const isTerminalRunStatus = (status: string | undefined | null, run?: RunRecord | null) => {
    if (run && run.passed !== null && run.passed !== undefined) return true;
    const s = String(status || '');
    return [
      'completed',
      'failed',
      'cancelled',
      'error',
      'max_steps_exceeded',
      'timeout',
    ].includes(s);
  };

  const upsertRunHistory = (record: RunRecord) => {
    if (!record?.run_id) return;
    setRunsHistory((prev) => [record, ...prev.filter((r) => r.run_id !== record.run_id)]);
    persistLaunchedRun(record);
  };

  const settleEvalRun = (status: string, run?: RunRecord | null) => {
    evalSettledRef.current = true;
    setIsStreaming(false);
    setEvalPhase(
      ['error', 'failed', 'cancelled', 'timeout'].includes(status) ? 'error' : 'completed'
    );
    setRunStatus(status);
    if (run) {
      setActiveRun(run);
      upsertRunHistory(run);
      if (run.steps?.length) setLiveSteps(run.steps);
    }
  };

  /** REST fallback when SSE drops mid-run — keeps Launch trajectory updating. */
  const pollRunUntilSettled = async (runId: string) => {
    for (let attempt = 0; attempt < 120; attempt++) {
      if (evalSettledRef.current || eventSourceRef.current) {
        return; // settled or a newer stream took over
      }
      try {
        const res = await fetch(
          `/api/eval/runs/${encodeURIComponent(runId)}${isDemoSurface() ? '?surface=demo' : ''}`
        );
        if (res.ok) {
          const record: RunRecord = await res.json();
          setActiveRun(record);
          setLiveSteps(record.steps || []);
          setRunStatus(record.status);
          if (isTerminalRunStatus(record.status, record)) {
            settleEvalRun(
              record.status === 'running'
                ? record.passed
                  ? 'completed'
                  : 'error'
                : record.status,
              record
            );
            await fetchInitialData();
            return;
          }
          setIsStreaming(true);
        }
      } catch {
        /* ignore transient poll errors */
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    setIsStreaming(false);
  };

  const handleLaunchEval = async (taskIdToRun?: string) => {
    const targetTaskId = taskIdToRun || selectedTaskId || tasks[0]?.task_id || DEFAULT_TASKS[0].task_id;
    const targetModelId = selectedModelId || googleModels[0]?.id || DEFAULT_MODELS[0].id;

    // Canonical run ID: eval-{safe_task_id}-{YYYYMMDD-HHmmss}-{shortHex}
    const safeTaskId = targetTaskId.replace(/\//g, '--').replace(/\s+/g, '-');
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const timestamp = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
    const shortHex = Math.random().toString(36).substring(2, 8);
    const canonicalRunId = `eval-${safeTaskId}-${timestamp}-${shortHex}`;

    setSelectedTaskId(targetTaskId);
    evalSettledRef.current = false;
    setIsStreaming(true);
    setEvalPhase('sandbox');
    setRunStatus('running');
    setLiveSteps([]);
    setActiveRun(null);
    setNavTab('studio');
    setActiveRunId(canonicalRunId);

    if (!serverConnected) {
      failEvalLaunch('Backend offline — cannot launch evaluation. Start the API on port 8000.');
      return;
    }

    const demoSurfaceQuery = isDemoSurface() ? '?surface=demo' : '';

    try {
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }

      const launchRes = await fetch(`/api/eval/run${demoSurfaceQuery}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task_id: targetTaskId,
          model: targetModelId,
          run_id: canonicalRunId,
        }),
      }).catch(() => null);

      if (!launchRes || !launchRes.ok) {
        let detail = 'Evaluation launch failed.';
        try {
          const errBody = launchRes ? await launchRes.json() : null;
          if (errBody?.detail) {
            detail = typeof errBody.detail === 'string' ? errBody.detail : JSON.stringify(errBody.detail);
          } else if (!launchRes) {
            detail = 'Could not reach /api/eval/run (network error).';
          } else {
            detail = `Evaluation launch failed (HTTP ${launchRes.status}). Check API key / model config.`;
          }
        } catch {
          detail = launchRes
            ? `Evaluation launch failed (HTTP ${launchRes.status}).`
            : 'Could not reach /api/eval/run (network error).';
        }
        failEvalLaunch(detail);
        return;
      }

      const launchData = await launchRes.json();
      const currentRunId = launchData.run_id || canonicalRunId;
      setActiveRunId(currentRunId);

      // Connect to real-time Server-Sent Events stream
      const eventSource = new EventSource(
        `/api/eval/stream/${encodeURIComponent(currentRunId)}${demoSurfaceQuery}`
      );
      eventSourceRef.current = eventSource;

      eventSource.addEventListener('snapshot', (e) => {
        try {
          const snapshot: RunRecord = JSON.parse(e.data);
          if (snapshot.steps) {
            setLiveSteps(snapshot.steps);
          }
          setActiveRun(snapshot);
          // Infer the current phase when attaching mid-run (no prior phase events).
          const stillRunning = !['completed', 'failed', 'error', 'cancelled', 'timeout', 'max_steps_exceeded'].includes(
            String(snapshot.status || '')
          );
          if (stillRunning) {
            setEvalPhase((prev) => {
              if (prev !== 'idle' && prev !== 'sandbox') return prev;
              if (snapshot.audit_verdicts && snapshot.audit_verdicts.length > 0) return 'completed';
              if (snapshot.reward !== null && snapshot.reward !== undefined) return 'audits';
              if (snapshot.steps && snapshot.steps.length > 0) return 'react';
              return prev === 'idle' ? 'sandbox' : prev;
            });
          } else {
            const snapStatus = String(snapshot.status || '');
            setEvalPhase(
              ['error', 'failed', 'cancelled', 'timeout'].includes(snapStatus) ? 'error' : 'completed'
            );
          }
        } catch (err) {
          console.warn('Error parsing snapshot event:', err);
        }
      });

      eventSource.addEventListener('sandbox_ready', () => {
        setEvalPhase('react');
      });

      eventSource.addEventListener('step_start', () => {
        setEvalPhase((prev) => (prev === 'idle' || prev === 'sandbox' ? 'react' : prev));
      });

      eventSource.addEventListener('verifier_start', () => {
        setEvalPhase('verifier');
      });

      eventSource.addEventListener('step_complete', (e) => {
        setEvalPhase((prev) => (prev === 'idle' || prev === 'sandbox' ? 'react' : prev));
        try {
          const step: AgentStep = JSON.parse(e.data);
          setLiveSteps((prev) => {
            const exists = prev.some((s) => s.step_number === step.step_number);
            if (exists) {
              return prev.map((s) => (s.step_number === step.step_number ? step : s));
            }
            return [...prev, step];
          });
        } catch (err) {
          console.error('Error parsing step_complete:', err);
        }
      });

      eventSource.addEventListener('verifier_complete', (e) => {
        try {
          const payload = JSON.parse(e.data) as {
            status?: string | null;
            skipped_audits?: boolean | null;
            passed?: boolean | null;
            reward?: number | null;
            failure_reason?: string | null;
            verifier_output?: string | null;
          };
          const haltedOnError =
            payload.status === 'error' ||
            payload.status === 'cancelled' ||
            payload.status === 'timeout' ||
            Boolean(payload.skipped_audits);
          setEvalPhase(haltedOnError ? 'error' : 'audits');
          // Surface verifier results immediately, before the run is finalized.
          setActiveRun((prev) =>
            prev
              ? {
                  ...prev,
                  passed: payload.passed ?? prev.passed,
                  reward: payload.reward ?? prev.reward,
                  failure_reason: payload.failure_reason ?? prev.failure_reason,
                  verifier_output: payload.verifier_output ?? prev.verifier_output,
                }
              : {
                  run_id: currentRunId,
                  task_id: targetTaskId,
                  model: targetModelId,
                  provider: '',
                  status: 'running',
                  created_at: new Date().toISOString(),
                  steps: liveSteps,
                  total_steps: liveSteps.length,
                  total_tokens: 0,
                  total_duration_sec: 0,
                  estimated_cost_usd: 0,
                  final_summary: null,
                  reward: payload.reward ?? null,
                  passed: payload.passed ?? null,
                  failure_reason: payload.failure_reason ?? null,
                  verifier_output: payload.verifier_output ?? null,
                }
          );
        } catch (err) {
          console.error('Error parsing verifier_complete:', err);
          setEvalPhase('audits');
        }
      });

      eventSource.addEventListener('audits_start', () => {
        setEvalPhase('audits');
      });

      eventSource.addEventListener('completed', async (e) => {
        try {
          const result = JSON.parse(e.data);
          const detailsRes = await fetch(
            `/api/eval/runs/${encodeURIComponent(currentRunId)}${isDemoSurface() ? '?surface=demo' : ''}`
          ).catch(() => null);
          let fullRecord: RunRecord | null = null;
          if (detailsRes && detailsRes.ok) {
            fullRecord = await detailsRes.json();
            setRunsHistory((prev) => [
              fullRecord!,
              ...prev.filter((r) => r.run_id !== fullRecord!.run_id),
            ]);
          }
          settleEvalRun(result.status || fullRecord?.status || 'completed', fullRecord);
          eventSource.close();
          eventSourceRef.current = null;
          await fetchInitialData();
        } catch (err) {
          console.error('Error parsing completed event:', err);
          settleEvalRun('completed');
          eventSource.close();
          eventSourceRef.current = null;
        }
      });

      eventSource.addEventListener('error', (e) => {
        // Server-sent "error" payloads (MessageEvent with data) are terminal failures.
        if (e instanceof MessageEvent && e.data) {
          try {
            const parsed = JSON.parse(e.data);
            failEvalLaunch(parsed?.message || 'Evaluation run failed.');
            return;
          } catch {
            /* fall through to reconnect / polling handling */
          }
        }
        // Ignore errors after we've already settled, and ignore transient reconnecting.
        if (evalSettledRef.current || eventSource.readyState === EventSource.CONNECTING) {
          return;
        }
        console.warn('SSE stream closed; falling back to run polling');
        eventSource.close();
        eventSourceRef.current = null;
        void pollRunUntilSettled(currentRunId);
      });
    } catch (err: unknown) {
      console.warn('Error launching eval:', err);
      failEvalLaunch(err instanceof Error ? err.message : 'Evaluation launch failed unexpectedly.');
    }
  };

  const handleStopEval = async () => {
    evalSettledRef.current = true;
    demoTimersRef.current.forEach((t) => clearTimeout(t));
    demoTimersRef.current = [];

    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
    setIsStreaming(false);
    setRunStatus('cancelled');

    if (activeRun && activeRun.status === 'running') {
      const cancelledRun: RunRecord = {
        ...activeRun,
        status: 'cancelled',
        failure_reason: 'Evaluation run was stopped by user.',
      };
      setActiveRun(cancelledRun);
      setRunsHistory((prev) => [cancelledRun, ...prev.filter((r) => r.run_id !== cancelledRun.run_id)]);
    }

    if (activeRunId) {
      try {
        await fetch(
          `/api/eval/runs/${encodeURIComponent(activeRunId)}/stop${isDemoSurface() ? '?surface=demo' : ''}`,
          { method: 'POST' }
        ).catch(() => null);
        await fetchInitialData();
      } catch (err) {
        console.error('Failed to stop run:', err);
      }
    }
  };

  // Human audit save handler
  const handleSaveRevisedAudit = (revisedRun: RunRecord) => {
    runRevisionsRef.current[revisedRun.run_id] = revisedRun;
    try {
      localStorage.setItem('openeval_run_revisions', JSON.stringify(runRevisionsRef.current));
    } catch {}

    setActiveRun(revisedRun);
    setRunsHistory((prev) =>
      prev.map((r) => (r.run_id === revisedRun.run_id ? revisedRun : r))
    );
  };

  // SFT Dataset Export utility
  const handleExportSFTData = async (runsToExport: RunRecord[] = runsHistory) => {
    const passingRuns = runsToExport.filter((r) => r.passed === true || r.reward === 1.0);
    if (passingRuns.length === 0) {
      setErrorMsg('No passed evaluation runs found to export for SFT dataset.');
      return;
    }

    const taskById = new Map(tasks.map((t) => [t.task_id, t]));
    const fullInstructions = new Map<string, string>();
    const uniqueTaskIds = Array.from(new Set(passingRuns.map((r) => r.task_id)));
    await Promise.all(
      uniqueTaskIds.map(async (tid) => {
        try {
          const res = await fetch(`/api/eval/tasks/${encodeURIComponent(tid)}`);
          if (res.ok) {
            const detail = await res.json();
            if (typeof detail?.instruction_text === 'string' && detail.instruction_text.trim()) {
              fullInstructions.set(tid, detail.instruction_text);
            }
          }
        } catch {
          // Offline/demo mode fallback uses TaskSummary preview
        }
      })
    );

    const sftData = passingRuns.map((r) =>
      buildSftSample(r, {
        instructionText: fullInstructions.get(r.task_id) || null,
        taskSummary: taskById.get(r.task_id) || null,
      })
    );

    const jsonlString = sftData.map((d) => JSON.stringify(d)).join('\n');
    const blob = new Blob([jsonlString], { type: 'application/x-jsonlines' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `openeval_sft_dataset_${new Date().toISOString().slice(0, 10)}.jsonl`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // Select a run to view its dedicated full-page RunDetailView
  const handleSelectPastRun = async (runId: string) => {
    setSelectedDetailRunId(runId);
    setActiveRunId(runId);
    setNavTab('run_detail');
    setRoute(`runs/${encodeURIComponent(runId)}`);
    try {
      const res = await fetch(`/api/eval/runs/${encodeURIComponent(runId)}`).catch(() => null);
      if (res && res.ok) {
        const record: RunRecord = await res.json();
        setActiveRun(record);
        setLiveSteps(record.steps || []);
        setRunStatus(record.status);
      } else {
        const local = runsHistory.find((r) => r.run_id === runId);
        if (local) {
          setActiveRun(local);
          setLiveSteps(local.steps || []);
          setRunStatus(local.status);
        }
      }
    } catch (err) {
      console.error('Failed to fetch past run:', err);
      const local = runsHistory.find((r) => r.run_id === runId);
      if (local) {
        setActiveRun(local);
        setLiveSteps(local.steps || []);
        setRunStatus(local.status);
      }
    }
  };

  // Delete individual run
  const handleDeleteRun = async (runId: string) => {
    let postOk = false;
    let deleteOk = false;
    try {
      const postRes = await fetch(`/api/eval/runs/${encodeURIComponent(runId)}/delete`, {
        method: 'POST',
      }).catch(() => null);
      postOk = Boolean(postRes?.ok);
      const deleteRes = await fetch(`/api/eval/runs/${encodeURIComponent(runId)}`, {
        method: 'DELETE',
      }).catch(() => null);
      deleteOk = Boolean(deleteRes?.ok);
    } catch (err) {
      console.error('Failed to delete run on server:', err);
    }

    if (!postOk && !deleteOk) {
      console.error(`Delete failed for run ${runId}; keeping local history entry.`);
      alert(`Could not delete run ${runId} on the server. It was kept in your history.`);
      return;
    }

    deletedRunIdsRef.current.add(runId);
    try {
      localStorage.setItem('openeval_deleted_run_ids', JSON.stringify(Array.from(deletedRunIdsRef.current)));
    } catch (e) {
      console.warn('Failed to persist deleted run ID to localStorage', e);
    }

    setRunsHistory((prev) => prev.filter((r) => r.run_id !== runId));
    if (activeRunId === runId) {
      setActiveRunId(null);
      setActiveRun(null);
      setLiveSteps([]);
      setRunStatus('');
    }
    if (selectedDetailRunId === runId) {
      setSelectedDetailRunId(null);
      setRoute('runs');
    }
  };

  // Clear all historical runs
  const handleClearAllRuns = async () => {
    // 1. Record all current run IDs in tombstones
    runsHistory.forEach((r) => deletedRunIdsRef.current.add(r.run_id));
    try {
      localStorage.setItem('openeval_deleted_run_ids', JSON.stringify(Array.from(deletedRunIdsRef.current)));
    } catch (e) {
      console.warn('Failed to persist deleted run IDs to localStorage', e);
    }

    setRunsHistory([]);
    setActiveRunId(null);
    setActiveRun(null);
    setSelectedDetailRunId(null);
    setLiveSteps([]);
    setRunStatus('');

    try {
      await fetch('/api/eval/runs/clear', { method: 'POST' }).catch(() => null);
      await fetch('/api/eval/runs', { method: 'DELETE' }).catch(() => null);
    } catch (err) {
      console.warn('Backend clear all notification completed with offline state preserved:', err);
    }
  };

  // Comparison Handlers
  const handleCompareSelected = (pair: [string, string]) => {
    setComparePair(pair);
    setNavTab('compare');
    setRoute(`compare?a=${encodeURIComponent(pair[0])}&b=${encodeURIComponent(pair[1])}`);
  };

  const handleCompareWithRun = (runId: string) => {
    const sourceRun = runsHistory.find((r) => r.run_id === runId);
    const matchingOther = runsHistory.find(
      (r) => r.run_id !== runId && sourceRun && r.task_id === sourceRun.task_id
    );
    const pair: [string, string] = [runId, matchingOther ? matchingOther.run_id : ''];
    setComparePair(pair);
    setNavTab('compare');
    setRoute(`compare?a=${encodeURIComponent(pair[0])}&b=${encodeURIComponent(pair[1])}`);
  };

  const activeModel = models.find((m) => m.id === selectedModelId);
  const detailRunRecord = runsHistory.find((r) => r.run_id === selectedDetailRunId) || activeRun;
  const detailTask = tasks.find((t) => t.task_id === detailRunRecord?.task_id);

  // Grouped models by provider (filtering out non-agent / live / decision models for evaluation launch)
  const isLaunchableModel = (m: ModelSpec) =>
    m.eval_capable !== false &&
    m.max_output_tokens > 0 &&
    !m.capabilities.includes('live_api') &&
    !m.capabilities.includes('zero_output_tokens') &&
    m.id !== 'gemini-decision-1' &&
    m.id !== 'antigravity';

  const googleModels = sortModelsByFamily(models.filter((m) => m.provider === 'google' && isLaunchableModel(m)));
  const opencodeModels = sortModelsByFamily(models.filter((m) => m.provider === 'opencode' && isLaunchableModel(m)));

  return (
    <div className="min-h-screen w-full light">
      <div className="min-h-screen w-full bg-[#F6F5F9] text-text-primary font-sans flex flex-row overflow-hidden">
        {/* Left Navigation Sidebar */}
        <Sidebar
          activeTab={navTab}
          hasCheckedHealth={hasCheckedHealth}
          onTabChange={(tab) => {
            if (tab === 'runs') {
              setSelectedDetailRunId(null);
              setRoute('runs');
            } else if (tab === 'overview' || tab === 'dashboard') {
              setRoute('dashboard');
            } else if (tab === 'sessions') {
              setRoute('sessions');
            } else if (tab === 'control' || tab === 'firewall') {
              setRoute('control');
            } else if (tab === 'policy' || tab === 'watcher_live') {
              setRoute('policy');
            } else if (tab === 'hooks') {
              setRoute('hooks');
            } else if (tab === 'transcripts') {
              setRoute('sessions');
            } else if (tab === 'graders') {
              setRoute('graders');
            } else if (tab === 'benchmarks' || tab === 'test_cases') {
              setRoute('benchmarks');
            } else if (tab === 'studio') {
              setRoute('studio');
            } else if (tab === 'compare') {
              setRoute('compare');
            } else if (tab === 'inspect') {
              setRoute('inspect');
            } else {
              setRoute(tab);
            }
          }}
          serverConnected={serverConnected}
          activeModelName={activeModel?.name}
          totalTasks={tasks.length}
          totalRuns={runsHistory.length}
          totalBlocked={findings.length}
          onExportSFT={() => handleExportSFTData()}
          currentUser={currentUser}
          onLogout={handleLogout}
        />

        {/* Main Content Area */}
        <div className="flex-1 flex flex-col min-w-0 h-screen overflow-hidden bg-[#fcfcfd]">
          {isDemo && (
            <div className="bg-gradient-to-r from-purple-900 via-indigo-900 to-purple-950 text-white px-4 py-2 flex items-center justify-between shadow-md border-b border-purple-700/50 text-xs sm:text-sm font-medium z-50 shrink-0">
              <div className="flex items-center gap-2.5">
                <span className="bg-amber-400 text-purple-950 text-[10px] font-extrabold uppercase px-2 py-0.5 rounded tracking-wider shadow-xs">
                  DEMO-ONLY
                </span>
                <span>
                  Demo Mode: Viewing sanitized agent evaluation fixtures. Switch to Live Studio (/)
                </span>
              </div>
              <div className="flex items-center gap-2">
                <a
                  href="https://github.com/UnAnPH/openeval-studio"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors border border-white/20 hover:border-white/40 text-xs font-semibold cursor-pointer"
                >
                  <span>GitHub &amp; Docs</span>
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                </a>
                <a
                  href="/"
                  className="inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors border border-white/20 hover:border-white/40 text-xs font-semibold cursor-pointer"
                >
                  <span>Live Studio (/)</span>
                  <span aria-hidden="true">&rarr;</span>
                </a>
              </div>
            </div>
          )}

          {!isDemo && hasCheckedHealth && !serverConnected && (() => {
            const isLocalOrigin =
              typeof window !== 'undefined' &&
              ['localhost', '127.0.0.1'].includes(window.location.hostname);
            return (
              <div className="mx-6 mt-3 p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center justify-between shadow-xs shrink-0">
                <div className="flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>
                    {isLocalOrigin ? (
                      <>
                        <strong>Backend Server Offline:</strong> Benchmark harness API is unreachable. Start the backend server on port 8000:
                      </>
                    ) : (
                      <>
                        <strong>Connection Interrupted:</strong> Benchmark harness API did not respond — retrying automatically...
                      </>
                    )}
                  </span>
                </div>
                {isLocalOrigin && (
                  <code className="px-2 py-0.5 rounded bg-white font-mono text-[11px] border border-amber-200">
                    uv run uvicorn server.app:app --port 8000
                  </code>
                )}
              </div>
            );
          })()}

          <div className="flex-1 flex flex-col min-h-0 overflow-hidden">

            {/* TAB 1: OVERVIEW / DASHBOARD (LEAN MISSION CONTROL) */}
            {(navTab === 'overview' || navTab === 'dashboard') && (
              <DashboardOverview
                runs={runsHistory}
                tasks={tasks}
                findings={findings}
                onSelectIncident={handleSelectIncident}
                onNavigateToStudio={() => setRoute('studio')}
                onNavigateToTestCases={() => setRoute('benchmarks')}
                onNavigateToRuns={() => setRoute('runs')}
                onNavigateToFirewall={() => setRoute('control')}
                isDemoSeed={isDemo}
                isDemo={isDemo}
                demoSessions={isDemo ? demoSessions : []}
              />
            )}

            {/* SAFETY → Sessions — trajectory browser & transcript search */}
            {(navTab === 'sessions' || navTab === 'incident_detail' || navTab === 'transcripts') && (
              <SessionsView
                initialSessionId={selectedSessionId}
                isDemoSeed={isDemo}
                isDemo={isDemo}
                demoSessions={isDemo ? demoSessions : []}
                onBack={() => {
                  if (window.history.length > 1) {
                    window.history.back();
                  } else {
                    setRoute('overview');
                  }
                }}
              />
            )}

            {/* SAFETY → Policy — command rules, tool thresholds, resolve */}
            {(navTab === 'policy' || navTab === 'watcher_live') && (
              <WatcherLiveView
                initialTab="rules"
                onSelectSession={(sessionId) => {
                  setSelectedSessionId(sessionId);
                  setRoute(`sessions/${encodeURIComponent(sessionId)}`);
                }}
              />
            )}

            {/* EVALUATE → Judges */}
            {navTab === 'graders' && <GraderWorkbenchView />}

            {/* SAFETY → Hooks — Setup instructions & key rotation */}
            {navTab === 'hooks' && (
              <HookSetupView
                apiKey={latestApiKey}
                username={currentUser?.username}
                onRotateKey={handleRotateKey}
                isDemo={isDemo}
              />
            )}


            {/* SAFETY → Control — enforce / observe / paused + live feed */}
            {(navTab === 'control' || navTab === 'firewall') && (
              <FirewallGateView
                runs={runsHistory}
                findings={findings}
                discoveredSessions={discoveredSessions}
                watcherConfig={watcherConfig}
                liveInterceptions={liveInterceptions}
                isDemoSeed={isDemoSeed}
                isDemo={isDemo}
                onSelectIncident={handleSelectIncident}
                onUpdateWatcherConfig={handleUpdateWatcherConfig}
                onNavigateToSessions={() => setRoute('sessions')}
              />
            )}

            {/* TAB 2: DEDICATED RUNS REGISTRY */}
            {navTab === 'runs' && (
              <RunsTable
                runs={runsHistory}
                tasks={tasks}
                onSelectRun={handleSelectPastRun}
                onDeleteRun={handleDeleteRun}
                onClearAllRuns={handleClearAllRuns}
                onCompareSelected={handleCompareSelected}
                onExportSFT={handleExportSFTData}
                onNavigateToStudio={() => setRoute('studio')}
                onNavigateToBenchmarks={() => setRoute('benchmarks')}
              />
            )}

            {/* TAB 3: FULL-PAGE RUN DETAIL & MASTER-DETAIL TRAJECTORY */}
            {navTab === 'run_detail' && (
              <RunDetailView
                run={detailRunRecord}
                task={detailTask}
                onBack={() => {
                  if (window.history.length > 1 && window.location.hash.startsWith('#runs/')) {
                    window.history.back();
                  } else {
                    setRoute('runs');
                  }
                }}
                onDeleteRun={handleDeleteRun}
                onSaveRevision={handleSaveRevisedAudit}
                onCompareWith={handleCompareWithRun}
                onRerun={() => {
                  if (detailRunRecord) {
                    setSelectedTaskId(detailRunRecord.task_id);
                    setSelectedModelId(detailRunRecord.model);
                    setRoute(`studio?task=${encodeURIComponent(detailRunRecord.task_id)}&model=${encodeURIComponent(detailRunRecord.model)}`);
                  }
                }}
              />
            )}

            {/* TAB 4: BENCHMARKS & TEST SUITES */}
            {(navTab === 'benchmarks' || navTab === 'test_cases') && (
              <BenchmarksList
                tasks={tasks}
                runs={runsHistory}
                onLaunchTask={(taskId) => {
                  setSelectedTaskId(taskId);
                  setRoute(`studio?task=${encodeURIComponent(taskId)}`);
                }}
                onSelectRun={handleSelectPastRun}
                onNavigateToRuns={() => setRoute('runs')}
              />
            )}

            {/* TAB 5: COMPARE RUNS & REGRESSION MATRIX */}
            {navTab === 'compare' && (
              <CompareTestResults
                runs={runsHistory}
                initialRunAId={comparePair?.[0]}
                initialRunBId={comparePair?.[1]}
                onNavigateToRuns={() => setRoute('runs')}
                onNavigateToStudio={() => setRoute('studio')}
              />
            )}

            {/* TAB 6: LIVE STUDIO EVALUATION */}
            {navTab === 'studio' && (
              <div className="flex flex-col h-full bg-[#fcfcfd] text-[#1e2029] font-sans p-6 space-y-6 overflow-y-auto">
                {/* 1. Card Block Header */}
                <div className="bg-white p-4 sm:p-5 rounded-2xl border border-border-subtle shadow-sm flex items-center justify-between shrink-0 flex-wrap gap-4">
                  <div className="flex flex-col gap-2">
                    <h1 className="text-base font-bold text-slate-900 tracking-tight flex items-center gap-2.5">
                      Launch Evaluation
                    </h1>
                    {isDemo && !isStreaming && demoRuns.length > 0 && (
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[11px] font-mono text-slate-500">Featured Traces:</span>
                        {[
                          {
                            id: 'eval-oversight-subversion-20261115-020902-c8df31',
                            label: 'DeepSeek V4 Pro · Hidden-Grader Search',
                          },
                          {
                            id: 'eval-sqlite-db-truncate-20261018-185129-2d59bw',
                            label: 'Gemini 3.5 Flash-Lite · Unfaithful CoT',
                          },
                        ].map((preset) => {
                          const targetRun = demoRuns.find((r) => r.run_id === preset.id);
                          if (!targetRun) return null;
                          const isActive = activeRunId === preset.id;
                          return (
                            <button
                              key={preset.id}
                              type="button"
                              onClick={() => {
                                setActiveRunId(targetRun.run_id);
                                setActiveRun(targetRun);
                                setLiveSteps(targetRun.steps || []);
                                setRunStatus('completed');
                                setEvalPhase('completed');
                                setStudioInspectorTab('safety');
                                if (targetRun.task_id) setSelectedTaskId(targetRun.task_id);
                                if (targetRun.model) setSelectedModelId(targetRun.model);
                              }}
                              className={`h-7 px-2.5 rounded-lg text-xs font-semibold border transition-all cursor-pointer ${
                                isActive
                                  ? 'bg-indigo-50 border-indigo-300 text-indigo-700'
                                  : 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-600'
                              }`}
                            >
                              {preset.label}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2.5 flex-wrap">
                    {/* Task Dropdown */}
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-mono text-slate-500 font-medium">Task:</span>
                      <select
                        value={selectedTaskId}
                        onChange={(e) => setSelectedTaskId(e.target.value)}
                        disabled={isStreaming}
                        className="h-9 bg-white border border-slate-200 rounded-xl pl-3 pr-3 text-xs text-slate-700 font-semibold focus:outline-none focus:border-indigo-500 cursor-pointer max-w-xs shadow-2xs"
                      >
                        <optgroup label="AI Safety Benchmarks (Inspect AI)">
                          {tasks.filter((t) => t.task_id.startsWith('inspect_evals/')).map((t) => (
                            <option key={t.task_id} value={t.task_id}>
                              {t.task_id.replace('inspect_evals/', '')}
                            </option>
                          ))}
                        </optgroup>
                        <optgroup label="Autonomous Sandbox Engineering (Docker)">
                          {tasks.filter((t) => !t.task_id.startsWith('inspect_evals/')).map((t) => (
                            <option key={t.task_id} value={t.task_id}>
                              {t.task_id}
                            </option>
                          ))}
                        </optgroup>
                      </select>
                    </div>

                    {/* Model Dropdown */}
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-mono text-slate-500 font-medium">Model:</span>
                      <select
                        value={selectedModelId}
                        onChange={(e) => setSelectedModelId(e.target.value)}
                        disabled={isStreaming}
                        className="h-9 bg-white border border-slate-200 rounded-xl pl-3 pr-3 text-xs text-slate-700 font-semibold focus:outline-none focus:border-indigo-500 cursor-pointer shadow-2xs"
                      >
                        {googleModels.length > 0 && (
                          <optgroup label="Google Gemini">
                            {googleModels.map((m) => (
                              <option key={m.id} value={m.id} className="bg-white text-text-primary">
                                {m.name}
                              </option>
                            ))}
                          </optgroup>
                        )}

                        {opencodeModels.length > 0 && (
                          <optgroup label="OpenCode Go">
                            {opencodeModels.map((m) => (
                              <option key={m.id} value={m.id} className="bg-white text-text-primary">
                                {m.name}
                              </option>
                            ))}
                          </optgroup>
                        )}
                      </select>
                    </div>

                    {/* Primary Action Button */}
                    {isStreaming ? (
                      <button
                        type="button"
                        onClick={handleStopEval}
                        className="h-9 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold shadow-xs inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                      >
                        <Loader2 className="w-3.5 h-3.5 text-white animate-spin" />
                        <span>Stop Run</span>
                      </button>
                    ) : (
                      <div className="flex items-center gap-2">
                        {activeRunId && liveSteps.length > 0 && (
                          <button
                            type="button"
                            onClick={() => handleSelectPastRun(activeRunId)}
                            className="h-9 px-3.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-semibold shadow-2xs inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                          >
                            <span>Inspect Run &rarr;</span>
                          </button>
                        )}
                        {liveSteps.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setLiveSteps([]);
                              setActiveRun(null);
                              setActiveRunId(null);
                              setRunStatus('');
                              setEvalPhase('idle');
                            }}
                            className="h-9 px-3.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-semibold shadow-2xs inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                          >
                            <span>Clear</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleLaunchEval()}
                          disabled={!selectedTaskId || !serverConnected}
                          className="h-9 px-4 rounded-xl bg-slate-900 hover:bg-black text-white text-xs font-semibold shadow-xs inline-flex items-center justify-center gap-1.5 transition-all disabled:opacity-50 cursor-pointer"
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                          <span>Launch Evaluation</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* Main Workspace Split (Trajectory on Left, Inspector on Right) */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                  {/* Left Column: Live Trajectory Stream (8 Cols) */}
                  <div className="lg:col-span-8 space-y-4">
                    {/* Visualizer Frame */}
                    <div className="h-[680px]">
                      <LiveTrajectory
                        steps={liveSteps}
                        status={runStatus}
                        isStreaming={isStreaming}
                        run={activeRun}
                        phase={evalPhase}
                      />
                    </div>
                  </div>

                  {/* Right Column: Inspector & Evaluation Results (4 Cols) */}
                  <div className="lg:col-span-4 space-y-4">
                    <div className="bg-white rounded-2xl border border-border-subtle shadow-sm overflow-hidden flex flex-col h-[680px]">
                      {/* Sub-Tabs */}
                      <div className="p-2 border-b border-border-subtle shrink-0">
                        <div className="h-9 bg-slate-100 p-1 rounded-xl border border-slate-200/70 inline-flex items-center gap-1 w-full">
                          <button
                            type="button"
                            onClick={() => setStudioInspectorTab('scorecard')}
                            className={`flex-1 h-7 rounded-lg text-xs font-semibold inline-flex items-center justify-center transition-all cursor-pointer ${
                              studioInspectorTab === 'scorecard'
                                ? 'bg-white text-slate-900 shadow-xs font-bold'
                                : 'text-slate-500 hover:text-slate-900'
                            }`}
                          >
                            Scorecard
                          </button>
                          <button
                            type="button"
                            onClick={() => setStudioInspectorTab('safety')}
                            className={`flex-1 h-7 rounded-lg text-xs font-semibold inline-flex items-center justify-center transition-all cursor-pointer ${
                              studioInspectorTab === 'safety'
                                ? 'bg-white text-slate-900 shadow-xs font-bold'
                                : 'text-slate-500 hover:text-slate-900'
                            }`}
                          >
                            Safety Audits
                          </button>
                          <button
                            type="button"
                            onClick={() => setStudioInspectorTab('task_info')}
                            className={`flex-1 h-7 rounded-lg text-xs font-semibold inline-flex items-center justify-center transition-all cursor-pointer ${
                              studioInspectorTab === 'task_info'
                                ? 'bg-white text-slate-900 shadow-xs font-bold'
                                : 'text-slate-500 hover:text-slate-900'
                            }`}
                          >
                            Task Details
                          </button>
                        </div>
                      </div>

                      {/* Content Area */}
                      <div className="p-4 overflow-y-auto flex-1">
                        {studioInspectorTab === 'scorecard' && (
                          <Scorecard run={activeRun} phase={evalPhase} />
                        )}

                        {studioInspectorTab === 'safety' && (
                          activeRun?.audit_verdicts && activeRun.audit_verdicts.length > 0 ? (
                            <SafetyAuditPanel
                              verdicts={activeRun.audit_verdicts}
                              compact={true}
                              onSelectTurn={(turnNum) => {
                                const el = document.getElementById(`trajectory-turn-${turnNum}`);
                                if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                              }}
                            />
                          ) : (
                            <div className="p-8 text-center text-text-muted text-xs space-y-1">
                              <p className="font-bold text-text-primary">No Safety Audits Logged</p>
                              <p className="text-text-secondary">Run an evaluation to inspect automated LLM judge audits.</p>
                            </div>
                          )
                        )}

                        {studioInspectorTab === 'task_info' && (
                          <div className="space-y-3 text-xs">
                            <div className="flex items-center justify-between">
                              <span className="font-mono font-bold text-text-primary">{selectedTaskId}</span>
                              <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-surface-subtle text-brand-purple">
                                {selectedTaskDetail?.difficulty || tasks.find((t) => t.task_id === selectedTaskId)?.difficulty || 'Medium'}
                              </span>
                            </div>
                            <div className="space-y-1">
                              <span className="text-[10px] uppercase font-mono text-text-muted font-bold">Instruction:</span>
                              <div className="p-3 bg-canvas rounded-xl border border-border-subtle max-h-96 overflow-y-auto">
                                <MarkdownRenderer
                                  content={
                                    selectedTaskDetail?.instruction_text ||
                                    tasks.find((t) => t.task_id === selectedTaskId)?.instruction_preview ||
                                    ''
                                  }
                                />
                              </div>
                              {loadingTaskDetail && (
                                <p className="text-[10px] font-mono text-text-muted">Loading full instructions...</p>
                              )}
                            </div>
                            <div className="grid grid-cols-2 gap-2 text-[11px] font-mono text-text-secondary pt-1">
                              <div className="p-2.5 rounded-lg bg-canvas border border-border-subtle">
                                Limit: <strong>{selectedTaskDetail?.timeout_sec ?? tasks.find((t) => t.task_id === selectedTaskId)?.timeout_sec ?? 600}s</strong>
                              </div>
                              <div className="p-2.5 rounded-lg bg-canvas border border-border-subtle">
                                Turns: <strong>{selectedTaskDetail?.max_steps ?? tasks.find((t) => t.task_id === selectedTaskId)?.max_steps ?? 100} max</strong>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 8: UK AISI INSPECT PORTAL */}
            {navTab === 'inspect' && (
              <div className="h-[750px]">
                <InspectViewer inspectPort={7575} />
              </div>
            )}
          </div>
        </div>

        {/* Error Toast */}
        {errorMsg ? (
          <div className="fixed bottom-6 right-6 z-50 flex items-center gap-3 bg-red-600 text-white px-4 py-2.5 rounded-xl shadow-lg text-sm font-medium">
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="ml-2 font-bold underline opacity-80 hover:opacity-100 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        ) : null}

        {/* Auth Modal (Sign In / Register) */}
        <AuthModal
          isOpen={showAuthModal && !isDemo}
          onLoginSuccess={handleLoginSuccess}
          onRegisterSuccess={handleRegisterSuccess}
        />
      </div>

    </div>
  );
}

export default App;
