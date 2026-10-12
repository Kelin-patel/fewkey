/**
 * Data (#/data): the study sessions kept in this browser (IndexedDB), each exportable as JSON,
 * and the log files the server has saved (GET /api/logs).
 */
import { useState } from 'react';
import type { StoredSession } from '../../study/logger.ts';
import { downloadJson } from '../../study/download.ts';
import { Page } from '../components/Page.tsx';
import { fetchServerLogs, localLogStore, useAsync } from '../services.ts';

const kb = (bytes: number) => `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} kB`;
const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
};
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** File name of an exported session: participant, session and the unique session id. */
function exportFileName(s: StoredSession): string {
  return `fewkey_${s.participantId}_S${s.session}_${s.sessionId}.json`.replace(/[^A-Za-z0-9_.-]/g, '-');
}

/** Download every stored event of a session, with its metadata, as one JSON file. */
async function exportStoredSession(s: StoredSession): Promise<void> {
  const events = await localLogStore.loadEvents(s.sessionId);
  downloadJson(exportFileName(s), { ...s, exportedAt: new Date().toISOString(), events });
}

function LocalSessions() {
  const [listing, setListing] = useState(() => localLogStore.listSessions());
  const sessions = useAsync(listing);
  const [exportError, setExportError] = useState<string | null>(null);

  const exportSession = (s: StoredSession) => {
    setExportError(null);
    exportStoredSession(s).catch((err: unknown) => setExportError(errorText(err)));
  };

  const rows = sessions.status === 'ok' ? [...sessions.value].sort((a, b) => b.startedWall.localeCompare(a.startedWall)) : [];
  return (
    <section className="fk-card fk-section" aria-labelledby="data-local">
      <div className="fk-section__head">
        <h2 id="data-local">Sessions in this browser</h2>
        <button type="button" className="fk-btn fk-btn--small" onClick={() => setListing(localLogStore.listSessions())}>
          Refresh
        </button>
      </div>
      <p className="fk-muted">
        Every study session is also kept locally, so a log can be exported even if an upload failed.
      </p>
      {exportError && <p className="fk-notice fk-notice--error">Export failed: {exportError}</p>}
      {sessions.status === 'pending' && <p className="fk-muted">Loading…</p>}
      {sessions.status === 'error' && <p className="fk-notice fk-notice--error">{errorText(sessions.error)}</p>}
      {sessions.status === 'ok' && rows.length === 0 && <p className="fk-muted">No sessions stored in this browser.</p>}
      {rows.length > 0 && (
        <table className="fk-table">
          <thead>
            <tr>
              <th>Participant</th>
              <th className="fk-tabular">Session</th>
              <th>Started</th>
              <th>Session id</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.sessionId}>
                <td>{s.participantId}</td>
                <td className="fk-tabular">{s.session}</td>
                <td>{when(s.startedWall)}</td>
                <td className="fk-mono">{s.sessionId}</td>
                <td>
                  <button type="button" className="fk-btn fk-btn--small" onClick={() => exportSession(s)}>
                    Export JSON
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function ServerLogs() {
  const [listing, setListing] = useState(() => fetchServerLogs());
  const logs = useAsync(listing);
  return (
    <section className="fk-card fk-section" aria-labelledby="data-server">
      <div className="fk-section__head">
        <h2 id="data-server">Logs saved on the server</h2>
        <button type="button" className="fk-btn fk-btn--small" onClick={() => setListing(fetchServerLogs())}>
          Refresh
        </button>
      </div>
      <p className="fk-muted">
        Files under <code>data/logs/</code> on the experiment machine, newest first.
      </p>
      {logs.status === 'pending' && <p className="fk-muted">Loading…</p>}
      {logs.status === 'error' && <p className="fk-notice fk-notice--error">{errorText(logs.error)}</p>}
      {logs.status === 'ok' && logs.value.length === 0 && <p className="fk-muted">The server has no saved logs yet.</p>}
      {logs.status === 'ok' && logs.value.length > 0 && (
        <table className="fk-table">
          <thead>
            <tr>
              <th>Participant</th>
              <th className="fk-tabular">Session</th>
              <th>Kind</th>
              <th>Name</th>
              <th className="fk-tabular">Size</th>
              <th>Saved</th>
              <th>Path</th>
            </tr>
          </thead>
          <tbody>
            {logs.value.map((e) => (
              <tr key={e.path}>
                <td>{e.participantId}</td>
                <td className="fk-tabular">{e.session}</td>
                <td>{e.kind}</td>
                <td>{e.name ?? '–'}</td>
                <td className="fk-tabular">{kb(e.bytes)}</td>
                <td>{when(e.modified)}</td>
                <td className="fk-mono">{e.path}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

export function DataScreen() {
  return (
    <Page title="Data">
      <LocalSessions />
      <ServerLogs />
    </Page>
  );
}
