/**
 * @file state-commits.js
 * @description Auto-batched commit scheduling and LMS persistence.
 * @internal Only used by state-manager.js
 */

import { eventBus } from '../core/event-bus.js';
import { logger } from '../utilities/logger.js';
import { classifyLmsError } from './lms-error-utils.js';

// Auto-batch debounce delay in milliseconds
const AUTO_BATCH_DELAY_MS = 500;
const MAX_RETRY_DELAY_MS = 60000;

export class CommitScheduler {
    /**
     * @param {import('./lms-connection.js').default} lmsConnection
     * @param {import('./state-domains.js').DomainStore} domainStore
     * @param {import('./transaction-log.js').TransactionLog} txLog
     */
    constructor(lmsConnection, domainStore, txLog) {
        this._lms = lmsConnection;
        this._domains = domainStore;
        this._txLog = txLog;

        this._autoBatchTimer = null;
        this._autoBatchDirty = false;
        this._autoBatchSuspendDirty = false;
        this._inFlightCommit = null;
        this._retryDelayMs = AUTO_BATCH_DELAY_MS;

        // While held, suspend_data is not written (native status, score and
        // location still commit). Used to avoid overwriting unreadable LMS
        // resume state until the learner makes new progress.
        this._suspendHold = null;
    }

    /**
     * Stops suspend_data writes until releaseSuspendHold() is called.
     * @param {string} reason
     */
    holdSuspendData(reason) {
        this._suspendHold = { reason };
    }

    releaseSuspendHold() {
        if (!this._suspendHold) return;
        logger.info(`[StateManager] Resuming suspend_data writes (held: ${this._suspendHold.reason})`);
        this._suspendHold = null;
    }

    get isSuspendHeld() {
        return this._suspendHold !== null;
    }

    /**
     * Writes suspend_data without letting a failure block the LMS commit.
     * Status, score and location are persisted natively, so an oversized or
     * rejected suspend_data must never prevent commit/terminate.
     * @returns {boolean} True if suspend_data was written
     */
    syncSuspendData() {
        if (this._suspendHold) {
            logger.debug(`[StateManager] suspend_data write skipped (held: ${this._suspendHold.reason})`);
            return false;
        }

        try {
            this._lms.setSuspendData(this._domains.state);
            return true;
        } catch (error) {
            const overflow = error?.code === 'SUSPEND_DATA_OVERFLOW';
            logger.error('[StateManager] suspend_data could not be written; committing status, score and location without it', {
                domain: 'state',
                operation: 'setSuspendData',
                overflow,
                error: error?.message,
                stack: error?.stack
            });
            eventBus.emit('state:suspendDataFailed', {
                error: error?.message,
                overflow,
                classification: classifyLmsError(error)
            });
            return false;
        }
    }

    /**
     * Schedules an auto-batched commit after a debounce delay.
     * @param {boolean} needsSuspendSync - Whether this write requires suspend_data sync
     */
    scheduleCommit(needsSuspendSync) {
        this._autoBatchDirty = true;
        if (needsSuspendSync) {
            this._autoBatchSuspendDirty = true;
        }

        if (this._autoBatchTimer) {
            clearTimeout(this._autoBatchTimer);
        }

        this._autoBatchTimer = setTimeout(() => {
            void this._executeCommit(false);
        }, AUTO_BATCH_DELAY_MS);

        logger.debug(`[StateManager] Auto-batch scheduled (${AUTO_BATCH_DELAY_MS}ms debounce)`);
    }

    /**
     * Immediately flushes any pending auto-batched writes.
     */
    async flush() {
        if (this._autoBatchTimer) {
            clearTimeout(this._autoBatchTimer);
            this._autoBatchTimer = null;
        }

        if (this._autoBatchDirty) {
            logger.debug('[StateManager] Force-flushing pending writes (critical action)');
            await this._executeCommit(true);
            return;
        }

        // If a commit is currently in-flight, wait for it before continuing.
        // If it fails, its writes are dirty again: retry them now so a
        // critical action does not give up on an earlier background failure.
        if (this._inFlightCommit) {
            await this._settleInFlightCommit();
            if (this._autoBatchDirty) await this.flush();
        }
    }

    /**
     * Commits state to LMS immediately. Used for critical paths (terminate, clearAllData).
     */
    async commitToLMS() {
        // Critical commits should not race with auto-batch commits.
        if (this._inFlightCommit) {
            await this._settleInFlightCommit();
        }

        if (this._autoBatchTimer) {
            clearTimeout(this._autoBatchTimer);
            this._autoBatchTimer = null;
        }

        // A critical commit writes full state immediately, so clear pending flags.
        this._autoBatchDirty = false;
        this._autoBatchSuspendDirty = false;

        eventBus.emit('state:commitStart');

        try {
            const stateSnapshot = {
                domains: Object.keys(this._domains.state),
                domainSizes: Object.fromEntries(
                    Object.entries(this._domains.state).map(([key, value]) => [
                        key,
                        JSON.stringify(value).length
                    ])
                ),
                totalSize: JSON.stringify(this._domains.state).length,
                totalSizeKB: (JSON.stringify(this._domains.state).length / 1024).toFixed(2)
            };

            logger.debug('[StateManager] Committing state:', stateSnapshot);

            this.syncSuspendData();
            this._inFlightCommit = this._lms.commit();
            await this._inFlightCommit;
            logger.debug('[StateManager] State committed to LMS');
            eventBus.emit('state:commitSuccess');
            eventBus.emit('state:committed');
            return true;
        } catch (error) {
            // Nothing was saved, so the next flush must write everything again.
            this._autoBatchDirty = true;
            this._autoBatchSuspendDirty = true;
            const classification = classifyLmsError(error);
            const stateSnapshot = {
                domains: Object.keys(this._domains.state),
                domainSizes: {},
                problematicDomains: [],
                recentTransactions: this._txLog.getRecent(5)
            };

            for (const [key, value] of Object.entries(this._domains.state)) {
                try {
                    const serialized = JSON.stringify(value);
                    stateSnapshot.domainSizes[key] = serialized.length;
                    if (serialized.length > 10000) {
                        stateSnapshot.problematicDomains.push({
                            domain: key,
                            size: serialized.length,
                            sizeKB: (serialized.length / 1024).toFixed(2)
                        });
                    }
                } catch (e) {
                    stateSnapshot.domainSizes[key] = 'SERIALIZATION_FAILED';
                    stateSnapshot.problematicDomains.push({ domain: key, error: e.message });
                }
            }

            logger.error('[StateManager] Commit failed with detailed diagnostics:', { domain: 'state', operation: 'commit', stack: error.stack, stateSnapshot });
            eventBus.emit('state:commitFailed', { error: error.message, classification, stateSnapshot });
            throw error;
        } finally {
            this._inFlightCommit = null;
        }
    }

    // --- Private ---

    /**
     * Waits until no commit is in flight. The commit's owner reports a failure
     * and marks its writes dirty again.
     */
    async _settleInFlightCommit() {
        while (this._inFlightCommit) {
            try {
                await this._inFlightCommit;
            } catch { /* Reported by the commit's owner. */ }
        }
    }

    async _executeCommit(propagateError = false) {
        this._autoBatchTimer = null;

        if (!this._autoBatchDirty) return;

        // Avoid overlapping commits; wait and re-evaluate dirty state.
        if (this._inFlightCommit) {
            await this._settleInFlightCommit();
            if (!this._autoBatchDirty) return;
        }

        eventBus.emit('state:commitStart');

        // Snapshot then clear dirty flags up-front so writes during await are preserved.
        const needsSuspendSync = this._autoBatchSuspendDirty;
        this._autoBatchDirty = false;
        this._autoBatchSuspendDirty = false;

        try {
            // A failed suspend_data write is retried on the next domain
            // write; it must not block committing the native CMI values.
            if (needsSuspendSync) {
                this.syncSuspendData();
            }

            this._inFlightCommit = this._lms.commit();
            await this._inFlightCommit;

            logger.debug('[StateManager] Auto-batch committed');
            this._retryDelayMs = AUTO_BATCH_DELAY_MS;
            eventBus.emit('state:commitSuccess');
            eventBus.emit('state:committed');
        } catch (error) {
            const classification = classifyLmsError(error);
            // Preserve failed write intent for a retry.
            this._autoBatchDirty = true;
            if (needsSuspendSync) {
                this._autoBatchSuspendDirty = true;
            }
            logger.error('[StateManager] Auto-batch commit failed:', { domain: 'state', operation: 'autoBatchCommit', stack: error.stack });
            eventBus.emit('state:commitFailed', { error: error.message, classification });
            this._retryDelayMs = Math.min(this._retryDelayMs * 2, MAX_RETRY_DELAY_MS);
            if (propagateError) throw error;
        } finally {
            this._inFlightCommit = null;

            // If writes happened during commit, schedule follow-up commit.
            if (this._autoBatchDirty && !this._autoBatchTimer) {
                this._autoBatchTimer = setTimeout(() => {
                    void this._executeCommit(false);
                }, this._retryDelayMs);
            }
        }
    }
}
