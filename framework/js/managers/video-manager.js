/**
 * @file video-manager.js
 * @description Singleton manager for video playback in SCORM courses.
 * Handles video for slides and standalone players with position persistence
 * and completion tracking for gating requirements.
 * 
 * Features:
 * - Single video instance per context
 * - Position persistence via stateManager
 * - Completion tracking with configurable threshold
 * - Event-based state communication
 * - Native HTML5 video support
 * 
 * @author Framework
 * @version 1.0.0
 */

import { eventBus } from '../core/event-bus.js';
import stateManager from '../state/index.js';
import { logger } from '../utilities/logger.js';
import {
    DEFAULT_MEDIA_COMPLETION_THRESHOLD,
    MediaKeys,
    normalizeCompletionThreshold
} from '../utilities/media-utils.js';

/**
 * Slack (seconds) allowed when deciding whether playback advanced
 * continuously. Larger forward jumps are seeks/scrubs and don't count as
 * watched time for completion.
 */
const CONTINUOUS_PLAYBACK_TOLERANCE_SECONDS = 1;

/**
 * @typedef {Object} VideoState
 * @property {string|null} currentSrc - Current video source URL
 * @property {string|null} contextId - Current context identifier
 * @property {string} contextType - Type of context ('slide' | 'standalone')
 * @property {number} position - Current playback position in seconds
 * @property {boolean} isPlaying - Whether video is currently playing
 * @property {boolean} isMuted - Whether video is muted
 * @property {number} duration - Total duration of current video
 * @property {number} volume - Volume level (0-1)
 * @property {boolean} required - Whether video completion is required for gating
 * @property {number} completionThreshold - Percentage (0-1) required for completion
 * @property {boolean} isCompleted - Whether video has reached completion threshold
 */

/**
 * @typedef {Object} VideoConfig
 * @property {string} src - Video file source path (relative to course/assets/)
 * @property {string} [poster] - Poster image path
 * @property {string} [captions] - VTT captions file path
 * @property {boolean} [autoplay=false] - Whether to autoplay when loaded
 * @property {boolean} [required=false] - Whether completion is required for gating
 * @property {number} [completionThreshold=0.95] - Percentage (0-1) required for completion
 */

class VideoManager {
    constructor() {
        /** @type {boolean} */
        this.isInitialized = false;

        /** @type {VideoState} */
        this.state = {
            currentSrc: null,
            contextId: null,
            contextType: 'slide',
            position: 0,
            isPlaying: false,
            isMuted: false,
            duration: 0,
            volume: 1,
            required: false,
            completionThreshold: DEFAULT_MEDIA_COMPLETION_THRESHOLD,
            isCompleted: false
        };

        /** @type {Map<string, number>} - Stores positions for each context */
        this.positionCache = new Map();

        /** @type {Map<string, boolean>} - Stores completion status for each context */
        this.completionCache = new Map();

        /** @type {Map<string, number>} - Furthest continuously-watched position for each context */
        this.watchedCache = new Map();

        /** @type {MediaKeys} - Which file each saved context belongs to */
        this.mediaKeys = new MediaKeys();

        /** @type {number} - Furthest position reached by continuous playback (seeking ahead doesn't count) */
        this.maxPositionReached = 0;

        /** @type {number|null} */
        this.updateInterval = null;

        /** @type {HTMLVideoElement|null} */
        this.activeVideo = null;
    }

    /**
     * Initializes the VideoManager. Must be called once during app startup.
     */
    initialize() {
        if (this.isInitialized) {
            logger.warn('[VideoManager] Already initialized');
            return;
        }

        // Restore persisted state
        this._hydrateFromState();

        this.isInitialized = true;
        logger.debug('[VideoManager] Initialized');

        eventBus.emit('video:initialized');
    }

    /**
     * Attaches event listeners to a video element for state tracking.
     * Unlike AudioManager, VideoManager doesn't own the video element -
     * each video-player component owns its own video element.
     * @param {HTMLVideoElement} video - The video element to attach to
     * @param {string} contextId - The context identifier
     * @param {VideoConfig} config - Video configuration
     */
    attachVideo(video, contextId, config) {
        this._requireInitialized();

        if (!video || !(video instanceof HTMLVideoElement)) {
            throw new Error('VideoManager.attachVideo: video element is required');
        }
        if (!contextId) {
            throw new Error('VideoManager.attachVideo: contextId is required');
        }

        const { src } = config;
        const savedPosition = this._getSavedPosition(contextId, src);

        video._videoManagerState = {
            currentSrc: src,
            contextId,
            contextType: config.contextType || 'standalone',
            duration: 0,
            position: 0,
            required: config.required || false,
            completionThreshold: normalizeCompletionThreshold(config.completionThreshold),
            isCompleted: this._isContextCompleted(contextId, src),
            // How far the learner actually watched, not where they scrubbed to.
            // Older saved state has no watched position; fall back to the saved position.
            maxPositionReached: this._getWatchedPosition(contextId, src) ?? savedPosition,
            lastPlaybackPosition: 0,
            lastPlaybackWallTime: 0
        };

        // Set up event listeners
        this._setupVideoListeners(video, contextId, savedPosition);

        if (!this.activeVideo) {
            this._activateVideo(video);
        }

        // Emit loadStart event
        eventBus.emit('video:loadStart', {
            contextId,
            contextType: video._videoManagerState.contextType,
            src
        });

        logger.debug(`[VideoManager] Attached video: ${contextId}`);
    }

    /**
     * Activates a rendered video, pausing and saving the previous context so
     * playback and completion events cannot be attributed to another player.
     * @private
     * @param {HTMLVideoElement} video
     */
    _activateVideo(video) {
        const localState = video?._videoManagerState;
        if (!localState || this.activeVideo === video) return;

        const previousVideo = this.activeVideo;
        if (previousVideo?._videoManagerState?.duration > 0) {
            if (Number.isFinite(previousVideo.currentTime)) {
                this.state.position = previousVideo.currentTime;
            }
            this._savePosition();
        }
        if (previousVideo && !previousVideo.paused) {
            previousVideo.pause();
        }

        this._stopPositionUpdates();
        this.activeVideo = video;
        this.maxPositionReached = localState.maxPositionReached;
        this.state = {
            currentSrc: localState.currentSrc,
            contextId: localState.contextId,
            contextType: localState.contextType,
            position: video.currentTime || localState.position || 0,
            isPlaying: !video.paused,
            isMuted: video.muted,
            duration: Number.isFinite(video.duration) && video.duration > 0
                ? video.duration
                : localState.duration,
            volume: video.volume,
            required: localState.required,
            completionThreshold: localState.completionThreshold,
            isCompleted: localState.isCompleted
        };
    }

    /**
     * Sets up event listeners on a video element.
     * @private
     * @param {HTMLVideoElement} video - The video element
     * @param {string} contextId - The context identifier
     * @param {number} savedPosition - Saved position to restore
     */
    _setupVideoListeners(video, contextId, savedPosition) {
        // Store reference for cleanup
        video._videoManagerContextId = contextId;
        video._videoManagerListeners = {};

        const listeners = video._videoManagerListeners;
        const localState = video._videoManagerState;

        listeners.loadedmetadata = () => {
            if (Number.isFinite(video.duration) && video.duration > 0) {
                localState.duration = video.duration;
            }

            // Restore position if we have one saved
            if (savedPosition > 0 && savedPosition < video.duration) {
                video.currentTime = savedPosition;
                localState.position = savedPosition;
            }
            if (Number.isFinite(video.duration) && video.duration > 0) {
                localState.maxPositionReached = Math.min(localState.maxPositionReached, video.duration);
            }
            this._resetPlaybackTracking(localState, localState.position);

            if (this.activeVideo === video) {
                this.state.duration = localState.duration;
                this.state.position = localState.position;
                this.maxPositionReached = localState.maxPositionReached;
            }

            eventBus.emit('video:loaded', {
                src: localState.currentSrc,
                duration: localState.duration,
                contextId,
                contextType: localState.contextType
            });
            this._emitProgress(contextId, localState);
        };

        listeners.play = () => {
            this._activateVideo(video);
            this._resetPlaybackTracking(localState, video.currentTime);
            this.state.isPlaying = true;
            this._startPositionUpdates(video);
            eventBus.emit('video:play', {
                contextId,
                src: localState.currentSrc,
                contextType: localState.contextType
            });
        };

        listeners.pause = () => {
            localState.position = video.currentTime;
            if (this.activeVideo === video) {
                this.state.position = video.currentTime;
                this.state.isPlaying = false;
                this._stopPositionUpdates();
                this._savePosition();
            }
            eventBus.emit('video:pause', {
                contextId,
                src: localState.currentSrc,
                contextType: localState.contextType,
                position: localState.position
            });
        };

        listeners.ended = () => {
            this._activateVideo(video);
            localState.position = video.duration;
            // Playback ran continuously to the end: the tail after the last
            // timeupdate counts as watched (a scrub to the end does not)
            this._trackContinuousPlayback(video, video.duration, { ended: true });
            this.state.isPlaying = false;
            this.state.position = video.duration;
            this.maxPositionReached = localState.maxPositionReached;
            this._stopPositionUpdates();
            this._savePosition();

            // Mark as completed if enough was watched
            this._checkAndMarkCompleted();

            this._emitProgress(contextId, localState);
            eventBus.emit('video:ended', { contextId, src: localState.currentSrc });
        };

        listeners.timeupdate = () => {
            localState.position = video.currentTime;

            // Advance the watched position only for continuous playback, so
            // scrubbing ahead can't complete required video
            this._trackContinuousPlayback(video, video.currentTime);

            if (this.activeVideo === video) {
                this.state.position = video.currentTime;
                this.maxPositionReached = localState.maxPositionReached;
                this._checkAndMarkCompleted();
            }
        };

        // A finished seek restarts continuity tracking from the new position
        listeners.seeked = () => {
            localState.position = video.currentTime;
            this._resetPlaybackTracking(localState, video.currentTime);
            // Periodic updates only run during playback
            this._emitProgress(contextId, localState);
        };

        listeners.volumechange = () => {
            if (this.activeVideo === video) {
                this.state.volume = video.volume;
                this.state.isMuted = video.muted;
                this._persistMuteState();
            }
        };

        listeners.error = () => {
            const error = video.error;
            const errorMessage = error ? `${error.code}: ${error.message}` : 'The file could not be loaded, or the browser does not support its format';

            if (this.activeVideo === video) {
                this.state.isPlaying = false;
                this._stopPositionUpdates();
            }

            logger.error(`[VideoManager] Video playback error: ${errorMessage}`, { domain: 'video', operation: 'playback', src: localState.currentSrc, contextId });
        };

        // Attach all listeners
        for (const [event, handler] of Object.entries(listeners)) {
            video.addEventListener(event, handler);
        }

        // A missing or unsupported file is reported on the <source>, not the video
        const sources = video.querySelectorAll?.('source') || [];
        sources[sources.length - 1]?.addEventListener('error', listeners.error, { once: true });

        // Apply persisted mute state
        video.muted = this.state.isMuted;
    }

    /**
     * Detaches event listeners from a video element.
     * @param {HTMLVideoElement} video - The video element
     */
    detachVideo(video) {
        if (!video || !video._videoManagerListeners) return;

        const localState = video._videoManagerState;
        const wasActive = this.activeVideo === video;

        // Save position before detaching. Until metadata loads the saved position
        // hasn't been restored, and saving would overwrite it with 0.
        if (wasActive && localState.duration > 0) {
            this.state.position = Number.isFinite(video.currentTime)
                ? video.currentTime
                : this.state.position;
            this._savePosition();
        }

        // Remove all listeners
        for (const [event, handler] of Object.entries(video._videoManagerListeners)) {
            video.removeEventListener(event, handler);
        }

        delete video._videoManagerListeners;
        delete video._videoManagerContextId;
        delete video._videoManagerState;

        // Clear state if this was the active video
        if (wasActive) {
            this._stopPositionUpdates();
            this.activeVideo = null;
            this._resetActiveState();
        }

        eventBus.emit('video:unloaded', { contextType: localState?.contextType || 'standalone' });
        logger.debug('[VideoManager] Detached video');
    }

    /** @private */
    _resetActiveState() {
        const { isMuted, volume } = this.state;
        this.state = {
            currentSrc: null,
            contextId: null,
            contextType: 'standalone',
            position: 0,
            isPlaying: false,
            isMuted,
            duration: 0,
            volume,
            required: false,
            completionThreshold: DEFAULT_MEDIA_COMPLETION_THRESHOLD,
            isCompleted: false
        };
        this.maxPositionReached = 0;
    }

    /**
     * Gets the current video state.
     * @returns {VideoState}
     */
    getState() {
        return { ...this.state };
    }

    /**
     * Gets the current playback position as a percentage.
     * @returns {number} Percentage (0-100)
     */
    getProgressPercentage() {
        if (!this.state.duration || !isFinite(this.state.duration)) return 0;
        return (this.state.position / this.state.duration) * 100;
    }

    /**
     * Checks if video is currently loaded.
     * @returns {boolean}
     */
    hasVideo() {
        return !!this.state.currentSrc;
    }

    /**
     * Checks if the current video has been completed.
     * @returns {boolean}
     */
    isCurrentVideoCompleted() {
        return this.state.isCompleted;
    }

    /**
     * Checks if video for a specific context has been completed.
     * @param {string} contextId - The context identifier
     * @param {string} [src] - Authored source, when the ID may be reused by another
     *     file. Without it, any completed file with this ID counts.
     * @returns {boolean}
     */
    isVideoCompleted(contextId, src) {
        return this._isContextCompleted(contextId, src);
    }

    // =================================================================
    // Private Methods
    // =================================================================

    /**
     * Throws if not initialized.
     * @private
     */
    _requireInitialized() {
        if (!this.isInitialized) {
            throw new Error('VideoManager: Not initialized. Call initialize() first.');
        }
    }

    /**
     * Emits a video's current position for the UI.
     * @private
     */
    _emitProgress(contextId, { currentSrc, position, duration }) {
        eventBus.emit('video:progress', {
            contextId,
            src: currentSrc,
            position,
            duration,
            percentage: duration > 0 ? (position / duration) * 100 : 0
        });
    }

    /**
     * Starts periodic position updates for UI.
     * @private
     * @param {HTMLVideoElement} video - The video element
     */
    _startPositionUpdates(video) {
        this._stopPositionUpdates();
        this.updateInterval = setInterval(() => {
            if (!video || video.paused) {
                this._stopPositionUpdates();
                return;
            }

            let duration = this.state.duration;
            if (!isFinite(duration) && isFinite(video.duration)) {
                duration = video.duration;
                this.state.duration = duration;
            }

            eventBus.emit('video:progress', {
                contextId: this.state.contextId,
                src: this.state.currentSrc,
                position: this.state.position,
                duration: duration,
                percentage: this.getProgressPercentage()
            });
        }, 250);
    }

    /**
     * Stops periodic position updates.
     * @private
     */
    _stopPositionUpdates() {
        if (this.updateInterval) {
            clearInterval(this.updateInterval);
            this.updateInterval = null;
        }
    }

    /**
     * Checks if completion threshold reached and marks completed.
     * @private
     */
    _checkAndMarkCompleted() {
        if (this.state.isCompleted) return;
        if (!this.state.duration || this.state.duration <= 0) return;

        const completionPercentage = this.maxPositionReached / this.state.duration;

        if (completionPercentage >= this.state.completionThreshold) {
            this.state.isCompleted = true;
            if (this.activeVideo?._videoManagerState) {
                this.activeVideo._videoManagerState.isCompleted = true;
            }
            this._markContextCompleted(this.state.contextId, this.state.currentSrc);

            logger.debug(`[VideoManager] Video completed: ${this.state.contextId}`);

            eventBus.emit('video:complete', {
                contextId: this.state.contextId,
                src: this.state.currentSrc,
                contextType: this.state.contextType,
                required: this.state.required
            });
        }
    }

    /**
     * Saves the current position for the current context.
     * @private
     */
    _savePosition() {
        if (!this.state.contextId || !Number.isFinite(this.state.position)) return;

        const key = this.mediaKeys.resolve(this.state.contextId, this.state.currentSrc, { claim: true });
        this.positionCache.set(key, this.state.position);
        const watched = Math.max(this.watchedCache.get(key) || 0, this.maxPositionReached || 0);
        if (watched > 0) {
            this.watchedCache.set(key, watched);
        }
        this._persistPositions();
    }

    /**
     * Gets the furthest continuously-watched position saved for a context.
     * @private
     * @param {string} contextId - Context identifier
     * @param {string} src - Authored source
     * @returns {number|null} Seconds, or null if none was saved
     */
    _getWatchedPosition(contextId, src) {
        const watched = this.watchedCache.get(this._getSavedKey(contextId, src));
        return Number.isFinite(watched) ? watched : null;
    }

    /**
     * Restarts continuity tracking from a position (after play, seek or load).
     * @private
     * @param {object} localState - The video's tracking state
     * @param {number} position - Current media position in seconds
     */
    _resetPlaybackTracking(localState, position) {
        localState.lastPlaybackPosition = Number.isFinite(position) ? position : 0;
        localState.lastPlaybackWallTime = Date.now();
    }

    /**
     * Advances maxPositionReached only when playback progressed continuously
     * from within the already-watched range: the media position may not
     * advance faster than real time (times playback rate) plus a small
     * tolerance. Seeks/scrubs forward therefore never count towards completion.
     * @private
     * @param {HTMLVideoElement} video - The video element
     * @param {number} currentPosition - Current media position in seconds
     * @param {object} [options]
     * @param {boolean} [options.ended=false] - Called from the 'ended' event
     */
    _trackContinuousPlayback(video, currentPosition, { ended = false } = {}) {
        const localState = video._videoManagerState;
        if (!localState || !Number.isFinite(currentPosition)) return;

        const previous = localState.lastPlaybackPosition;
        const now = Date.now();
        const elapsedSeconds = Math.max(0, (now - localState.lastPlaybackWallTime) / 1000);
        localState.lastPlaybackPosition = currentPosition;
        localState.lastPlaybackWallTime = now;

        // Paused/seeking position changes are not watching
        if (!ended && (video.paused || video.seeking)) return;

        const advance = currentPosition - previous;
        const rate = Math.max(1, video.playbackRate || 1);
        const isContinuous = advance >= 0 &&
            advance <= elapsedSeconds * rate + CONTINUOUS_PLAYBACK_TOLERANCE_SECONDS;
        const startedWithinWatchedRange = previous <= localState.maxPositionReached + CONTINUOUS_PLAYBACK_TOLERANCE_SECONDS;

        if (isContinuous && startedWithinWatchedRange && currentPosition > localState.maxPositionReached) {
            localState.maxPositionReached = currentPosition;
        }
    }

    /**
     * Gets the saved position for a context.
     * @private
     * @param {string} contextId - Context identifier
     * @returns {number} Saved position in seconds (0 if none)
     */
    _getSavedPosition(contextId, src) {
        return this.positionCache.get(this._getSavedKey(contextId, src)) || 0;
    }

    /**
     * Gets the key a file's saved progress is under. Progress saved without an
     * owner (by an older version) becomes this file's.
     * @private
     */
    _getSavedKey(contextId, src) {
        const claim = [this.positionCache, this.watchedCache, this.completionCache]
            .some(cache => cache.has(contextId));
        return this.mediaKeys.resolve(contextId, src, { claim });
    }

    /**
     * Checks if a context has been completed.
     * @private
     * @param {string} contextId - Context identifier
     * @returns {boolean}
     */
    _isContextCompleted(contextId, src) {
        if (!src) {
            return [...this.completionCache].some(([key, completed]) =>
                completed && MediaKeys.belongsTo(key, contextId));
        }
        return this.completionCache.get(this._getSavedKey(contextId, src)) || false;
    }

    /**
     * Marks a context as completed.
     * @private
     * @param {string} contextId - Context identifier
     */
    _markContextCompleted(contextId, src) {
        if (!contextId) return;
        this.completionCache.set(this.mediaKeys.resolve(contextId, src, { claim: true }), true);
        this._persistCompletions();
    }

    /**
     * Restores state from stateManager on initialization.
     * @private
     */
    _hydrateFromState() {
        try {
            const videoState = stateManager.getDomainState('video');
            if (videoState) {
                // Restore position cache
                if (videoState.positions) {
                    this.positionCache = new Map(Object.entries(videoState.positions));
                }

                // Restore continuously-watched positions
                if (videoState.watched) {
                    this.watchedCache = new Map(Object.entries(videoState.watched));
                }

                // Restore completion cache
                if (videoState.completions) {
                    this.completionCache = new Map(Object.entries(videoState.completions));
                }

                this.mediaKeys = new MediaKeys(videoState.sources);

                // Restore mute preference
                if (typeof videoState.isMuted === 'boolean') {
                    this.state.isMuted = videoState.isMuted;
                }

                logger.debug('[VideoManager] Hydrated state from stateManager');
            }
        } catch (error) {
            logger.warn('[VideoManager] Failed to hydrate state:', error.message);
        }
    }

    /**
     * Persists position cache to stateManager.
     * @private
     */
    _persistPositions() {
        try {
            const currentState = stateManager.getDomainState('video') || {};
            currentState.positions = Object.fromEntries(this.positionCache);
            currentState.watched = Object.fromEntries(this.watchedCache);
            currentState.sources = this.mediaKeys.toJSON();
            stateManager.setDomainState('video', currentState);
        } catch (error) {
            logger.warn('[VideoManager] Failed to persist positions:', error.message);
        }
    }

    /**
     * Persists completion cache to stateManager.
     * @private
     */
    _persistCompletions() {
        try {
            const currentState = stateManager.getDomainState('video') || {};
            currentState.completions = Object.fromEntries(this.completionCache);
            currentState.sources = this.mediaKeys.toJSON();
            stateManager.setDomainState('video', currentState);
        } catch (error) {
            logger.warn('[VideoManager] Failed to persist completions:', error.message);
        }
    }

    /**
     * Persists mute state to stateManager.
     * @private
     */
    _persistMuteState() {
        try {
            const currentState = stateManager.getDomainState('video') || {};
            currentState.isMuted = this.state.isMuted;
            stateManager.setDomainState('video', currentState);
        } catch (error) {
            logger.warn('[VideoManager] Failed to persist mute state:', error.message);
        }
    }
}

// Export singleton instance
const videoManager = new VideoManager();
export default videoManager;
