import { useEffect, useState } from 'react';
import type { AiModelInfo, AiSettingsUpdate, AiStatus } from '../../../shared/dto';
import { APP_NAME } from '../../../shared/app-info';
import { TEST_IDS } from '../../../shared/testids';
import { useToasts } from '../../components/Toasts';
import { formatCost, formatUsage } from '../../lib/ai-format';
import { useAiStatus } from '../../lib/ai';
import { useInvoke } from '../../lib/hooks';
import { errorMessage, invoke } from '../../lib/ipc';
import { keyStatusText, modelOptions, priceHint } from './settings-helpers';
import './settings.css';

/** Settings: the AI assistant's provider, key and model. */
export function SettingsPage() {
  const toasts = useToasts();
  const live = useAiStatus();
  const [local, setLocal] = useState<AiStatus>();
  const status = local ?? live;
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [testMessage, setTestMessage] = useState<{ ok: boolean; text: string }>();
  const [models, setModels] = useState<AiModelInfo[]>([]);
  const usage = useInvoke('ai:usage', [], [], { refreshOn: 'all' });

  // A newer status from the event stream wins over an older setter response.
  const [seenLive, setSeenLive] = useState<AiStatus>();
  if (live !== seenLive) {
    setSeenLive(live);
    setLocal(undefined);
  }

  const provider = status?.provider;
  useEffect(() => {
    if (!provider) return;
    let alive = true;
    invoke('ai:models', { provider })
      .then((m) => {
        if (alive) setModels(m);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [provider]);

  const guard = async (context: string, fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toasts.error(e, context);
    } finally {
      setBusy(false);
    }
  };

  if (!status) {
    return (
      <section className="screen" data-testid={TEST_IDS.settingsPage}>
        <h1 data-testid={TEST_IDS.routeTitle}>Settings</h1>
        <p className="loading" role="status">
          Loading…
        </p>
        <AboutSupport />
      </section>
    );
  }

  const update = (patch: AiSettingsUpdate) =>
    guard('Save setting', async () => setLocal(await invoke('ai:settings', patch)));

  const saveKey = () =>
    guard('Save key', async () => {
      const s = await invoke('ai:setKey', { provider: status.provider, key: key.trim() });
      setKey('');
      setTestMessage(undefined);
      setLocal(s);
      toasts.info('Key saved.');
    });

  const testKey = () =>
    guard('Test key', async () => {
      const r = await invoke('ai:testKey', { provider: status.provider });
      setTestMessage({ ok: r.ok, text: r.message });
      if (r.ok && r.models) setModels(r.models);
    });

  const clearKey = () => {
    if (!window.confirm('Remove the stored key from this computer?')) return;
    void guard('Clear key', async () => {
      setLocal(await invoke('ai:clearKey', { provider: status.provider }));
      setTestMessage(undefined);
    });
  };

  const options = modelOptions(models, status.model);
  const current = options.find((m) => m.id === status.model);
  const hint = priceHint(current);
  const totals = usage.data;

  return (
    <section className="screen set-screen" data-testid={TEST_IDS.settingsPage}>
      <h1 data-testid={TEST_IDS.routeTitle}>Settings</h1>
      <h2 className="set-heading">AI assistant</h2>
      <p className="muted set-help">
        The key is encrypted on this computer and goes only from the main process to the provider.
        More providers will follow.
      </p>

      {!status.encryptionAvailable && (
        <div className="banner" role="alert">
          Keys cannot be stored on this system because encryption is not available.
        </div>
      )}

      <div className="set-grid">
        <label className="field">
          <span className="field-label">Provider</span>
          <select
            className="select"
            value={status.provider}
            disabled={busy}
            data-testid={TEST_IDS.aiProvider}
            onChange={(e) => void update({ provider: e.target.value as AiStatus['provider'] })}
          >
            {status.providers.map((p) => (
              <option key={p.id} value={p.id} disabled={!p.available}>
                {p.available ? p.label : `${p.label} (later)`}
              </option>
            ))}
          </select>
        </label>

        <label className="checkbox">
          <input
            type="checkbox"
            checked={status.enabled}
            disabled={busy}
            data-testid={TEST_IDS.aiEnabled}
            onChange={(e) => void update({ enabled: e.target.checked })}
          />
          Enable AI assistant
        </label>

        <div className="field">
          <label className="field-label" htmlFor="ai-key-field">
            API key
          </label>
          <div className="toolbar set-key-row">
            <input
              id="ai-key-field"
              className="input set-key"
              type="password"
              value={key}
              autoComplete="off"
              spellCheck={false}
              placeholder={status.keyStored ? 'Enter a new key to replace it' : 'Paste your key'}
              disabled={!status.encryptionAvailable}
              data-testid={TEST_IDS.aiKeyInput}
              onChange={(e) => setKey(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || key.trim() === '' || !status.encryptionAvailable}
              data-testid={TEST_IDS.aiKeySave}
              onClick={() => void saveKey()}
            >
              Save
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy || !status.keyStored}
              data-testid={TEST_IDS.aiKeyTest}
              onClick={() => void testKey()}
            >
              Test
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy || !status.keyStored}
              data-testid={TEST_IDS.aiKeyClear}
              onClick={clearKey}
            >
              Clear
            </button>
          </div>
          <span className="muted" role="status" data-testid={TEST_IDS.aiKeyStatus}>
            {keyStatusText(status.keyStored)}
          </span>
          {testMessage && (
            <span className={testMessage.ok ? 'set-ok' : 'field-error'} role="status">
              {testMessage.text}
            </span>
          )}
        </div>

        <label className="field">
          <span className="field-label">Model</span>
          <select
            className="select"
            value={status.model}
            disabled={busy}
            data-testid={TEST_IDS.aiModel}
            onChange={(e) => void update({ model: e.target.value })}
          >
            {options.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
          {hint && <span className="muted">{hint}</span>}
        </label>
      </div>

      <h2 className="set-heading">Usage</h2>
      <p className="set-usage" data-testid={TEST_IDS.aiUsageTotals}>
        {totals
          ? [
              `${totals.runs} ${totals.runs === 1 ? 'run' : 'runs'}`,
              formatUsage(totals.usage),
              formatCost(totals.costUsd),
            ]
              .filter(Boolean)
              .join(' · ')
          : usage.error
            ? `Usage unavailable: ${usage.error}`
            : 'Loading…'}
      </p>
      <p className="muted set-help">Totals for the open database. Costs are estimates.</p>
      <AboutSupport />
    </section>
  );
}

/** About & support: versions, data and log folders, and the issue report. Always visible. */
function AboutSupport() {
  const info = useInvoke('support:info', [], []);
  const [status, setStatus] = useState<{ ok: boolean; text: string }>();
  const [busy, setBusy] = useState(false);
  const [includeDumps, setIncludeDumps] = useState(false);
  const i = info.data;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setStatus({ ok: false, text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };
  const saveReport = () =>
    run(async () => {
      const r = await invoke('support:saveReport', { includeCrashDumps: includeDumps });
      if (!r) return;
      const n = r.files.length;
      setStatus({ ok: true, text: `Saved ${r.path} (${n} ${n === 1 ? 'file' : 'files'})` });
    });
  const openLogs = () => run(() => invoke('support:openLogs'));

  return (
    <div data-testid={TEST_IDS.aboutSection}>
      <h2 className="set-heading">About &amp; support</h2>
      <p className="about-title" data-testid={TEST_IDS.aboutVersion}>
        {i ? `${i.appName} ${i.appVersion}` : APP_NAME}
      </p>
      {i && (
        <dl className="about-list">
          <dt>Electron</dt>
          <dd>{i.electron}</dd>
          <dt>Chrome</dt>
          <dd>{i.chrome}</dd>
          <dt>Node</dt>
          <dd>{i.node}</dd>
          <dt>System</dt>
          <dd>
            {i.platform} {i.arch}, {i.osVersion}
          </dd>
          <dt>Data folder</dt>
          <dd className="about-path">{i.userDataDir}</dd>
          <dt>Logs folder</dt>
          <dd className="about-path" data-testid={TEST_IDS.aboutLogsDir}>
            {i.logsDir}
          </dd>
        </dl>
      )}
      {info.error && <p className="field-error">Support information unavailable: {info.error}</p>}
      <div className="toolbar">
        <button
          type="button"
          className="btn"
          disabled={busy}
          data-testid={TEST_IDS.supportOpenLogs}
          onClick={() => void openLogs()}
        >
          Open logs folder
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy}
          data-testid={TEST_IDS.supportSaveReport}
          onClick={() => void saveReport()}
        >
          Save issue report…
        </button>
      </div>
      <label className="support-dumps">
        <input
          type="checkbox"
          className="checkbox"
          checked={includeDumps}
          data-testid={TEST_IDS.supportIncludeDumps}
          onChange={(e) => setIncludeDumps(e.target.checked)}
        />
        Include crash dumps
      </label>
      <p className="muted set-help">
        The report holds logs and system information (your home folder shown as ~). It never
        includes databases, imported data or settings, and the API key is removed from the logs.
        Crash dumps are snapshots of the app memory and may contain fragments of what was open,
        including the key: include them only when asked.
      </p>
      <p
        className={status && !status.ok ? 'field-error' : 'support-status'}
        role="status"
        data-testid={TEST_IDS.supportReportStatus}
      >
        {status?.text}
      </p>
    </div>
  );
}
