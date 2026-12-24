// @vitest-environment jsdom
/**
 * Audio/video player UI against the real media managers: completion tracking,
 * failed loads and controls used while paused.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const engagement = vi.hoisted(() => ({
    trackStandaloneAudioComplete: vi.fn(), trackStandaloneVideoComplete: vi.fn(), trackSlideVideoComplete: vi.fn()
}));
const store = vi.hoisted(() => ({ domains: {} }));

vi.mock('../../../framework/js/engagement/engagement-manager.js', () => ({ default: engagement }));
vi.mock('../../../framework/js/navigation/NavigationState.js', () => ({ getCurrentSlideId: () => 'slide-1' }));
vi.mock('../../../framework/js/state/index.js', () => ({
    default: {
        getDomainState: (key) => store.domains[key],
        setDomainState: (key, value) => { store.domains[key] = value; }
    }
}));
vi.mock('../../../framework/js/utilities/logger.js', () => ({
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() }
}));

let AudioPlayer, VideoPlayer, audioManager, videoManager, logger;
let players;

/** jsdom media elements don't load or play: make their state writable. */
function mockMedia(el, { duration = 0 } = {}) {
    const state = { duration, currentTime: 0, paused: true, error: null, seeking: false };
    for (const key of Object.keys(state)) {
        Object.defineProperty(el, key, { configurable: true, get: () => state[key], set: (v) => { state[key] = v; } });
    }
    el.load = vi.fn(() => { state.error = null; });
    el.play = vi.fn(() => { state.paused = false; el.dispatchEvent(new Event('play')); return Promise.resolve(); });
    el.pause = vi.fn(() => { state.paused = true; el.dispatchEvent(new Event('pause')); });
    return el;
}

const $ = (selector) => document.querySelector(selector);
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function mount(html, Player) {
    document.body.insertAdjacentHTML('beforeend', html);
    const player = Player.init(document.body.lastElementChild);
    players.push(player);
    return player;
}

const mountAudio = (id, extra = '') => mount(
    `<div id="${id}" data-component="audio-player" data-audio-id="${id}" data-audio-src="audio/${id}.mp3" ${extra}></div>`, AudioPlayer);
const mountVideo = (id, extra = '') => mount(
    `<div id="${id}" data-component="video-player" data-video-id="${id}" data-video-src="video/${id}.mp4" ${extra}></div>`, VideoPlayer);

function startAudio(player, duration = 100) {
    player.container.querySelector('.audio-btn-play').click();
    const audio = audioManager.audio;
    audio.duration = duration;
    audio.dispatchEvent(new Event('loadedmetadata'));
    audio.dispatchEvent(new Event('canplaythrough'));
}

function failAudio() {
    audioManager.audio.error = { code: 2, message: 'network' };
    audioManager.audio.dispatchEvent(new Event('error'));
}

beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    store.domains = {};
    players = [];
    document.body.innerHTML = '<div id="audio-player" hidden></div>';
    AudioPlayer = await import('../../../framework/js/components/ui-components/audio-player.js');
    VideoPlayer = await import('../../../framework/js/components/ui-components/video-player.js');
    ({ default: audioManager } = await import('../../../framework/js/managers/audio-manager.js'));
    ({ default: videoManager } = await import('../../../framework/js/managers/video-manager.js'));
    ({ logger } = await import('../../../framework/js/utilities/logger.js'));
    audioManager.initialize();
    videoManager.initialize();
    mockMedia(audioManager.audio);
});

afterEach(() => {
    players.forEach(player => player.destroy());
    delete window.__COURSECODE_PORTABLE_ASSETS__;
});

describe('standalone audio player', () => {
    it('counts completion without data-audio-required, as documented', () => {
        const player = mountAudio('intro');
        startAudio(player);
        audioManager.maxPositionReached = 100;
        audioManager._checkAndMarkCompleted();
        expect(engagement.trackStandaloneAudioComplete).toHaveBeenCalledWith('slide-1', 'intro');
    });

    it('counts audio that was already completed on an earlier visit', () => {
        audioManager.completionCache.set('standalone-intro', true);
        mountAudio('intro');
        expect(engagement.trackStandaloneAudioComplete).toHaveBeenCalledWith('slide-1', 'intro');
    });

    it('can be retried after the file fails to load', async () => {
        const player = mountAudio('intro');
        const play = player.container.querySelector('.audio-btn-play');
        play.click();
        expect(play.disabled).toBe(true);
        failAudio();
        await flush();
        expect(play.disabled).toBe(false);
        expect(player.container.classList.contains('audio-player-loading')).toBe(false);

        audioManager.audio.load.mockClear();
        play.click();
        expect(audioManager.audio.load).toHaveBeenCalledTimes(1);
        expect(audioManager.audio.play).toHaveBeenCalled();
    });

    it('stays usable when another player takes over while it is loading', async () => {
        const first = mountAudio('one');
        const second = mountAudio('two');
        first.container.querySelector('.audio-btn-play').click();
        second.container.querySelector('.audio-btn-play').click();
        await flush();
        expect(first.container.querySelector('.audio-btn-play').disabled).toBe(false);
    });

    it('shows the new position when seeking while paused', () => {
        const player = mountAudio('intro');
        startAudio(player);
        audioManager.pause();
        const slider = player.container.querySelector('[role="slider"]');
        slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        expect(slider.getAttribute('aria-valuenow')).toBe('5');
        expect(player.container.querySelector('.audio-time-current').textContent).toBe('0:05');
    });

    it('plays assets embedded in a portable export', () => {
        expect(audioManager._resolvePath('data:audio/mpeg;base64,AAAA')).toBe('data:audio/mpeg;base64,AAAA');
    });
});

describe('slide audio player', () => {
    beforeEach(() => AudioPlayer.setup());

    it('leaves the loading state when narration fails so it can be retried', async () => {
        const load = audioManager.load({ src: 'audio/a.mp3' }, 'slide-1', 'slide').catch(() => {});
        expect($('#audio-player').classList.contains('audio-player-loading')).toBe(true);
        failAudio();
        await load;
        expect($('#audio-player').hidden).toBe(false);
        expect($('#audio-player').classList.contains('audio-player-loading')).toBe(false);
        expect($('#audio-player .audio-btn-play').disabled).toBe(false);
    });

    it('plays from where the learner rewound to after the end', async () => {
        const load = audioManager.load({ src: 'audio/a.mp3' }, 'slide-1', 'slide');
        audioManager.audio.duration = 100;
        audioManager.audio.dispatchEvent(new Event('loadedmetadata'));
        audioManager.audio.dispatchEvent(new Event('canplaythrough'));
        await load;
        audioManager.audio.dispatchEvent(new Event('ended'));
        expect($('.audio-btn-play').getAttribute('aria-label')).toBe('Restart audio');
        expect($('[role="slider"]').getAttribute('aria-valuenow')).toBe('100');

        audioManager.seek(60);
        expect($('.audio-btn-play').getAttribute('aria-label')).toBe('Play audio');
        $('.audio-btn-play').click();
        expect(audioManager.audio.currentTime).toBe(60);
    });
});

describe('modal audio controls', () => {
    it('do not keep the click handler of an earlier modal', () => {
        const footer = document.createElement('div');
        footer.innerHTML = AudioPlayer.renderCompactPlayer();
        AudioPlayer.initAudioControlsInContainer(footer);
        footer._audioStateUpdateCleanup();
        AudioPlayer.initAudioControlsInContainer(footer);
        footer.querySelector('[data-action="audio-mute"]').click();
        expect(audioManager.getState().isMuted).toBe(true);
        footer._audioStateUpdateCleanup();
    });
});

describe('video player', () => {
    const ready = (player, duration = 100) => {
        mockMedia(player.video, { duration });
        player.video.dispatchEvent(new Event('loadedmetadata'));
    };

    it('counts completion without data-video-required, as documented', () => {
        const player = mountVideo('intro');
        ready(player);
        videoManager.maxPositionReached = 100;
        videoManager._checkAndMarkCompleted();
        expect(engagement.trackStandaloneVideoComplete).toHaveBeenCalledWith('slide-1', 'intro');
    });

    it('counts a video that was already completed on an earlier visit', () => {
        videoManager.completionCache.set('video-intro', true);
        mountVideo('intro');
        expect(engagement.trackStandaloneVideoComplete).toHaveBeenCalledWith('slide-1', 'intro');
    });

    it('updates the mute button', () => {
        const player = mountVideo('intro');
        const mute = player.container.querySelector('.video-btn-mute');
        mute.click();
        expect(mute.getAttribute('aria-label')).toBe('Unmute video');
        mute.click();
        expect(mute.getAttribute('aria-label')).toBe('Mute video');
    });

    it('shows the resume position on revisit', () => {
        videoManager.positionCache.set('video-intro', 30);
        const player = mountVideo('intro');
        ready(player);
        expect(player.container.querySelector('.video-time-current').textContent).toBe('0:30');
    });

    it('shows the new position when seeking while paused, on every player', () => {
        mountVideo('first');
        const second = mountVideo('second');
        ready(second);
        const slider = second.container.querySelector('[role="slider"]');
        slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
        second.video.dispatchEvent(new Event('seeked'));
        expect(slider.getAttribute('aria-valuenow')).toBe('100');
    });

    it('reports a video file that cannot be loaded', () => {
        const player = mountVideo('missing');
        player.container.querySelector('source').dispatchEvent(new Event('error'));
        expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('playback error'),
            expect.objectContaining({ src: 'video/missing.mp4' }));
    });

    it('shows captions and lets the learner turn them off', () => {
        const player = mountVideo('intro', 'data-video-captions="video/intro.vtt"');
        expect(player.container.querySelector('track').default).toBe(true);
        const track = { mode: 'showing' };
        Object.defineProperty(player.video, 'textTracks', { value: [track] });
        const button = player.container.querySelector('[data-action="video-captions"]');
        button.click();
        expect(track.mode).toBe('hidden');
        expect(button.getAttribute('aria-pressed')).toBe('false');
    });

    it('uses native video fullscreen where elements cannot go fullscreen (iPhone)', () => {
        const player = mountVideo('intro');
        player.video.webkitEnterFullscreen = vi.fn();
        player.container.querySelector('.video-btn-fullscreen').click();
        expect(player.video.webkitEnterFullscreen).toHaveBeenCalled();
    });

    it('names embedded YouTube and Vimeo frames', () => {
        const player = mountVideo('yt', 'data-video-src="ignored"');
        player.container.dataset.videoSrc = 'https://youtu.be/dQw4w9WgXcQ';
        players.push(VideoPlayer.init(player.container));
        expect(player.container.querySelector('iframe').title).toBe('YouTube video');
    });

    it('plays assets embedded in a portable export', () => {
        const player = mount('<div data-video-id="p" data-video-src="data:video/mp4;base64,AAAA"></div>', VideoPlayer);
        expect(player.container.querySelector('source').getAttribute('src')).toBe('data:video/mp4;base64,AAAA');
    });
});

describe('media paths', () => {
    it('accepts the documented assets/ prefix as well as paths inside course/assets', () => {
        expect(audioManager._resolvePath('assets/audio/a.mp3')).toMatch(/^\.\/course\/assets\/audio\/a\.mp3\?v=/);
        expect(audioManager._resolvePath('audio/a.mp3')).toMatch(/^\.\/course\/assets\/audio\/a\.mp3\?v=/);
        const player = mount('<div data-video-id="v" data-video-src="assets/video/a.mp4"></div>', VideoPlayer);
        expect(player.container.querySelector('source').getAttribute('src')).toBe('./course/assets/video/a.mp4');
    });
});

describe('leaving before media has loaded', () => {
    it('keeps the saved audio position', async () => {
        audioManager.positionCache.set('slide-1', 42);
        const load = audioManager.load({ src: 'audio/a.mp3' }, 'slide-1').catch(() => {});
        audioManager.unload();
        await load;
        expect(audioManager.positionCache.get('slide-1')).toBe(42);
    });

    it('keeps the saved audio position when the file fails', async () => {
        audioManager.positionCache.set('slide-1', 42);
        const load = audioManager.load({ src: 'audio/a.mp3' }, 'slide-1').catch(() => {});
        failAudio();
        await load;
        audioManager.unload();
        expect(audioManager.positionCache.get('slide-1')).toBe(42);
    });

    it('keeps the saved video position', () => {
        videoManager.positionCache.set('video-intro', 42);
        mountVideo('intro').destroy();
        expect(videoManager.positionCache.get('video-intro')).toBe(42);
    });
});
