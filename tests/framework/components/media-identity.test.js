// @vitest-environment jsdom
/**
 * Players, media managers and the engagement manager together: which file a
 * completion belongs to when IDs are reused, and slide-wide video completion.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ domains: {}, slideId: 'one' }));

vi.mock('../../../framework/js/state/index.js', () => ({
    default: {
        getDomainState: (key) => structuredClone(store.domains[key]),
        setDomainState: (key, value) => { store.domains[key] = structuredClone(value); }
    }
}));
vi.mock('../../../framework/js/navigation/NavigationState.js', () => ({ getCurrentSlideId: () => store.slideId }));
vi.mock('../../../framework/js/utilities/logger.js', () => ({
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() }
}));

let AudioPlayer, VideoPlayer, audioManager, videoManager, engagementManager;

/** Loads the modules again, as a new session does, keeping saved state. */
async function startSession() {
    vi.resetModules();
    AudioPlayer = await import('../../../framework/js/components/ui-components/audio-player.js');
    VideoPlayer = await import('../../../framework/js/components/ui-components/video-player.js');
    ({ default: audioManager } = await import('../../../framework/js/managers/audio-manager.js'));
    ({ default: videoManager } = await import('../../../framework/js/managers/video-manager.js'));
    ({ default: engagementManager } = await import('../../../framework/js/engagement/engagement-manager.js'));
    engagementManager.courseConfig = {
        structure: ['one', 'two'].map(id => ({ id, engagement: config }))
    };
    audioManager.initialize();
    videoManager.initialize();
}

const config = { required: true, requirements: [{ type: 'slideVideoComplete' }] };
const video = (id, src) => `<div data-component="video-player" data-video-id="${id}" data-video-src="${src}"></div>`;
const audio = (id, src) => `<div data-component="audio-player" data-audio-id="${id}" data-audio-src="${src}"></div>`;

function showSlide(slideId, html) {
    VideoPlayer.destroyAllVideoPlayers();
    AudioPlayer.destroyAllStandaloneAudioPlayers();
    store.slideId = slideId;
    document.body.innerHTML = `<div id="slide-container"><div class="slide">${html}</div></div>`;
    engagementManager.initSlide(slideId, config);
    return [...VideoPlayer.initVideoPlayers(document.body), ...AudioPlayer.initStandaloneAudioPlayers(document.body)];
}

function watch(player) {
    videoManager._activateVideo(player.video);
    videoManager.state.duration = 100;
    videoManager.state.position = 100;
    videoManager.maxPositionReached = 100;
    videoManager._checkAndMarkCompleted();
    videoManager._savePosition();
}

function listen(player) {
    player.container.querySelector('.audio-btn-play').click();
    Object.defineProperty(audioManager.audio, 'duration', { configurable: true, get: () => 100 });
    audioManager.audio.dispatchEvent(new Event('loadedmetadata'));
    audioManager.audio.dispatchEvent(new Event('canplaythrough'));
    audioManager.maxPositionReached = 100;
    audioManager._checkAndMarkCompleted();
}

const tracked = (slideId) => store.domains.engagement?.[slideId]?.tracked
    ?? { standaloneVideoComplete: [], standaloneAudioComplete: [] };

beforeEach(async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    store.domains = {};
    await startSession();
});

afterEach(() => {
    VideoPlayer.destroyAllVideoPlayers();
    AudioPlayer.destroyAllStandaloneAudioPlayers();
    vi.restoreAllMocks();
});

describe('slideVideoComplete', () => {
    it('completes once every video on the slide was watched', () => {
        const [a, b] = showSlide('one', video('a', 'a.mp4') + video('b', 'b.mp4'));
        watch(a);
        expect(engagementManager.isSlideComplete('one')).toBe(false);
        watch(b);
        expect(engagementManager.isSlideComplete('one')).toBe(true);
    });

    it('does not wait for embeds that never report playback', () => {
        const [a] = showSlide('one', video('a', 'a.mp4') + video('yt', 'https://youtu.be/dQw4w9WgXcQ'));
        watch(a);
        expect(engagementManager.isSlideComplete('one')).toBe(true);
    });

    it('completes for a video watched in an earlier session', async () => {
        watch(showSlide('one', video('a', 'a.mp4'))[0]);
        await startSession();
        showSlide('two', video('a', 'a.mp4'));
        expect(engagementManager.isSlideComplete('two')).toBe(true);
    });
});

describe('a video ID reused for another file', () => {
    it('does not complete the other file, or resume it from the first one', async () => {
        watch(showSlide('one', video('clip', 'a.mp4'))[0]);
        const [second] = showSlide('two', video('clip', 'b.mp4'));
        expect(tracked('two').standaloneVideoComplete).toEqual([]);
        expect(second.video._videoManagerState).toMatchObject({ isCompleted: false, maxPositionReached: 0 });

        await startSession();
        showSlide('two', video('clip', 'b.mp4'));
        expect(tracked('two').standaloneVideoComplete).toEqual([]);
        watch(VideoPlayer.getVideoPlayer('clip'));
        expect(tracked('two').standaloneVideoComplete).toEqual(['clip']);
        expect(videoManager.isVideoCompleted('video-clip', 'a.mp4')).toBe(true);
    });

    it('needs both files when they are on the same slide', () => {
        const [a, b] = showSlide('one', video('clip', 'a.mp4') + video('clip', 'b.mp4'));
        watch(a);
        expect(tracked('one').standaloneVideoComplete).toEqual([]);
        watch(b);
        expect(tracked('one').standaloneVideoComplete).toEqual(['clip']);
    });

    it('stops both players when the slide is left', () => {
        const players = showSlide('one', video('clip', 'a.mp4') + video('clip', 'b.mp4'));
        VideoPlayer.destroyAllVideoPlayers();
        expect(players.map(player => player.video._videoManagerListeners)).toEqual([undefined, undefined]);
    });
});

describe('an audio ID reused for another file', () => {
    it('does not complete the other file', () => {
        listen(showSlide('one', audio('clip', 'a.mp3'))[0]);
        expect(tracked('one').standaloneAudioComplete).toEqual(['clip']);
        const [second] = showSlide('two', audio('clip', 'b.mp3'));
        expect(tracked('two').standaloneAudioComplete).toEqual([]);
        listen(second);
        expect(tracked('two').standaloneAudioComplete).toEqual(['clip']);
    });

    it('drives only the player whose file is playing', () => {
        const [a, b] = showSlide('one', audio('clip', 'a.mp3') + audio('clip', 'b.mp3'));
        listen(a);
        expect([a.isActive, b.isActive]).toEqual([true, false]);
        expect(tracked('one').standaloneAudioComplete).toEqual([]);
        listen(b);
        expect(tracked('one').standaloneAudioComplete).toEqual(['clip']);
    });

    it('is cleared for every file when the ID is reset', () => {
        listen(showSlide('one', audio('clip', 'a.mp3'))[0]);
        listen(showSlide('two', audio('clip', 'b.mp3'))[0]);
        audioManager.resetCompletion('standalone-clip');
        expect(audioManager.isAudioCompleted('standalone-clip')).toBe(false);
    });
});

describe('progress saved by an older version', () => {
    it('is kept, and belongs to the first file that uses the ID', async () => {
        store.domains = {
            video: { positions: { 'video-clip': 40 }, watched: { 'video-clip': 60 }, completions: { 'video-clip': true } },
            audio: { positions: { 'standalone-clip': 40 }, completions: { 'standalone-clip': true } }
        };
        await startSession();
        const [player] = showSlide('one', video('clip', 'a.mp4') + audio('clip', 'a.mp3'));
        expect(player.video._videoManagerState).toMatchObject({ isCompleted: true, maxPositionReached: 60 });
        expect(tracked('one').standaloneVideoComplete).toEqual(['clip']);
        expect(tracked('one').standaloneAudioComplete).toEqual(['clip']);

        showSlide('two', video('clip', 'b.mp4') + audio('clip', 'b.mp3'));
        expect(tracked('two').standaloneVideoComplete).toEqual([]);
        expect(tracked('two').standaloneAudioComplete).toEqual([]);
    });
});
