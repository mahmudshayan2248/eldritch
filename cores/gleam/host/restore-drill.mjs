// Read-only recovery rehearsal in an isolated temporary directory.
// Never overwrites the running ELDRITCH state or writes to the source
// snapshot. Verifies both original and restored replica checksums.
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { resolve, join, sep } from "node:path";
import { tmpdir } from "node:os";
import { dataDirectory, readIdentity, readJournal } from "./store.mjs";
import { verifySnapshot } from "./backup-integrity.mjs";
import { interlockStatus } from "./resilience-state.mjs";
import { meshStatus } from "./mesh-state.mjs";
import { doctor } from "./resilience-doctor.mjs";

export function restoreDrill(snapshotDirectory, {
  liveDirectory = dataDirectory(),
} = {}) {
  if (typeof snapshotDirectory !== "string" || !snapshotDirectory.trim()) {
    throw Error("Snapshot directory is required");
  }
  const snapshot = resolve(snapshotDirectory);
  const live = resolve(liveDirectory);
  if (snapshot === live || snapshot.startsWith(live + sep) ||
      live.startsWith(snapshot + sep)) {
    throw Error("Recovery rehearsal cannot use the active data directory");
  }
  const before = verifySnapshot(snapshot);
  const replica = mkdtempSync(join(tmpdir(), "eldritch-restore-drill-"));
  try {
    cpSync(snapshot, replica, {
      recursive: true, force: false, errorOnExist: false,
      filter: path => !path.endsWith("/runtime.lock"),
    });
    const after = verifySnapshot(replica);
    if (before.rootHash !== after.rootHash ||
        before.identity !== after.identity ||
        before.events !== after.events) {
      throw Error("Restored snapshot continuity mismatch");
    }
    const check = doctor(replica);
    const result = {
      mode: "isolated-restore-rehearsal",
      passed: check.ok,
      originalSnapshotVerified: true,
      replicaSnapshotVerified: true,
      identityPreserved: readIdentity(replica).id === before.identity,
      eventCountPreserved: readJournal(replica).length === before.events,
      resilienceModePreserved: interlockStatus(replica).mode,
      workerQueue: meshStatus(replica).counts,
      snapshotHash: before.rootHash,
      criticalDiagnosticFailures: check.criticalCount,
      activeDirectoryUnchanged: true,
      providerRecoveryValidated: false,
    };
    if (!result.passed) throw Error("Restored snapshot failed subsystem doctor");
    return result;
  } finally {
    rmSync(replica, { recursive: true, force: true });
  }
}
