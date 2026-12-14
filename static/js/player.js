/**
 * Mond Play — 재생 엔진
 * Web Audio API 기반 음악 재생, 큐, 셔플/반복 관리
 */

const Player = {
    audio: null,
    queue: [],
    currentIndex: -1,
    isPlaying: false,
    isShuffle: false,
    shuffleOrder: [],   // 셀플 모드에서 미리 섭어둘 재생 순서 (queue 인덱스 나열)
    shufflePos: -1,     // shuffleOrder 내 현재 위치
    repeatMode: 'none', // 'none' | 'all' | 'one'
    volume: 1,
    isMuted: false,
    isDragging: false,
    playbackRate: 1.0,   // 재생 속도
    speedOptions: [0.5, 0.75, 1.0, 1.25, 1.5, 2.0],
    crossfadeSeconds: 0, // 크로스페이드 시간 (0 = 해제, 1~8초)
    _isCrossfadingOut: false,
    _crossfadeInTimer: null,
    _playingSong: null,
    _pendingSeekSongId: null,
    _stopTimeTriggered: false,
    _lastSavedPosTime: 0,

    // ─── LRC 싱크 가사 ───
    lrcLines: [],        // [{ time: 초, text: '가사' }, ...]
    isLrcMode: false,    // LRC 타임코드 포함 여부
    currentLrcIndex: -1, // 현재 활성 가사 줄 인덱스

    init() {
        this.audio = document.getElementById('audio-element');
        this._bindEvents();
        this._bindControls();

        // 저장된 볼륨 복원
        const savedVolume = localStorage.getItem('mp-volume');
        if (savedVolume !== null) {
            this.volume = parseFloat(savedVolume);
            this.audio.volume = this.volume;
            this._updateVolumeUI();
        }

        // 저장된 셔플/반복 상태 복원
        const savedShuffle = localStorage.getItem('mp-shuffle');
        if (savedShuffle === 'true') {
            this.isShuffle = true;
            document.getElementById('btn-shuffle').classList.add('active');
        }
        const savedRepeat = localStorage.getItem('mp-repeat');
        if (savedRepeat) {
            this.repeatMode = savedRepeat;
            this._updateRepeatUI();
        }

        // 저장된 재생 속도 복원
        const savedSpeed = localStorage.getItem('mp-speed');
        if (savedSpeed) {
            this.playbackRate = parseFloat(savedSpeed);
            this.audio.playbackRate = this.playbackRate;
            this._updateSpeedUI();
        }

        // 저장된 크로스페이드 설정 복원
        const savedCrossfade = localStorage.getItem('mp-crossfade');
        if (savedCrossfade !== null) {
            this.crossfadeSeconds = parseInt(savedCrossfade) || 0;
        }

        // 창을 닫기 전 '재생 위치 기억' 곡의 현재 위치 저장
        window.addEventListener('beforeunload', () => {
            this._saveRememberedPosition(this._playingSong || this.currentSong(), true);
        });
    },

    _bindEvents() {
        const audio = this.audio;

        audio.addEventListener('timeupdate', () => {
            if (!this.isDragging) {
                this._updateProgress();
            }

            const song = this.currentSong();

            // 재생 위치 기억 (2초 간격 저장)
            if (song && song.remember_position && this.isPlaying) {
                this._saveRememberedPosition(song, false);
            }

            // 곡별 중단 시간(stop_time) 도달 시 자동 종료
            if (song && song.stop_time > 0 && !this.isDragging && !this._stopTimeTriggered && audio.duration > 0) {
                const effectiveStop = this._getEffectiveStopTime(song, audio.duration);
                if (effectiveStop < audio.duration && audio.currentTime >= effectiveStop) {
                    this._stopTimeTriggered = true;
                    this._onTrackEnd();
                    return;
                }
            }

            // 스마트 크로스페이드 (곡 종료 직전 볼륨 페이드아웃)
            this._handleCrossfadeTimeUpdate();

            // LRC 싱크 가사 업데이트 (동적 곡별 오프셋 적용)
            if (this.isLrcMode && !document.getElementById('lyrics-panel').classList.contains('hidden')) {
                const offset = this._getCurrentLrcOffset();
                this._syncLyrics(audio.currentTime + offset);
            }
        });

        audio.addEventListener('ended', () => {
            this._onTrackEnd();
        });

        audio.addEventListener('loadedmetadata', () => {
            document.getElementById('total-time').textContent = this._formatTime(audio.duration);

            const song = this.currentSong();
            if (song && this._pendingSeekSongId === song.id && audio.duration > 0) {
                this._pendingSeekSongId = null;
                const startTime = this._getEffectiveStartTime(song);
                const stopTime = this._getEffectiveStopTime(song, audio.duration);

                let appliedResume = false;
                if (song.remember_position) {
                    const savedPos = parseFloat(localStorage.getItem(`mp-pos-song-${song.id}`));
                    if (!isNaN(savedPos) && savedPos > startTime + 1 && savedPos < stopTime - 2) {
                        audio.currentTime = savedPos;
                        appliedResume = true;
                        if (window.App) App.showToast(`⏱ 이전 위치(${this._formatTime(savedPos)})에서 이어서 재생합니다`);
                    }
                }
                if (!appliedResume && startTime > 0 && startTime < stopTime) {
                    audio.currentTime = startTime;
                }
                this._updateProgress();
            }
        });

        audio.addEventListener('play', () => {
            this.isPlaying = true;
            this._updatePlayButton();
        });

        audio.addEventListener('pause', () => {
            this.isPlaying = false;
            this._updatePlayButton();
            this._saveRememberedPosition(this._playingSong || this.currentSong(), true);
        });

        audio.addEventListener('error', (e) => {
            console.error('오디오 재생 오류:', e);
            App.showToast('재생할 수 없는 파일입니다');
        });
    },

    _bindControls() {
        // 재생/일시정지
        document.getElementById('btn-play').addEventListener('click', () => this.togglePlay());

        // 이전/다음
        document.getElementById('btn-prev').addEventListener('click', () => this.prev());
        document.getElementById('btn-next').addEventListener('click', () => this.next());

        // 셔플
        document.getElementById('btn-shuffle').addEventListener('click', () => this.toggleShuffle());

        // 반복
        document.getElementById('btn-repeat').addEventListener('click', () => this.toggleRepeat());

        // 진행 바 (마우스 + 모바일/태블릿 터치 지원)
        const progressContainer = document.getElementById('progress-container');
        progressContainer.addEventListener('mousedown', (e) => this._onProgressStart(e));
        progressContainer.addEventListener('touchstart', (e) => this._onProgressStart(e), { passive: false });

        // 볼륨 (마우스 + 터치 지원, 클릭/터치 영역 확대)
        const volumeContainer = document.getElementById('volume-container');
        const volumeTouchTarget = volumeContainer.closest('.volume-slider-container') || volumeContainer;
        volumeTouchTarget.addEventListener('mousedown', (e) => this._onVolumeStart(e));
        volumeTouchTarget.addEventListener('touchstart', (e) => this._onVolumeStart(e), { passive: false });
        document.getElementById('btn-volume').addEventListener('click', () => this.toggleMute());

        // 큐 토글
        document.getElementById('btn-queue').addEventListener('click', () => {
            const panel = document.getElementById('queue-panel');
            panel.classList.toggle('hidden');
        });
        document.getElementById('btn-close-queue').addEventListener('click', () => {
            document.getElementById('queue-panel').classList.add('hidden');
        });

        // 가사 토글
        document.getElementById('btn-lyrics').addEventListener('click', () => {
            const panel = document.getElementById('lyrics-panel');
            panel.classList.toggle('hidden');
            if (!panel.classList.contains('hidden')) {
                this._updateLyricsPanel();
            }
        });
        document.getElementById('btn-close-lyrics').addEventListener('click', () => {
            document.getElementById('lyrics-panel').classList.add('hidden');
        });

        // 좋아요 버튼
        document.getElementById('player-like-btn').addEventListener('click', () => {
            if (this.currentSong()) {
                this._toggleLike(this.currentSong().id);
            }
        });

        // ─── 모바일 풀스크린 플레이어 (Now Playing) 전환 ───
        const playerBar = document.getElementById('player-bar');
        const nowPlaying = document.querySelector('.player-now-playing');
        const mobileHeader = document.getElementById('player-mobile-header');
        
        nowPlaying.addEventListener('click', (e) => {
            // 좋아요 버튼 클릭 시 패스하고 PC 화면에서는 무시
            if (e.target.closest('#player-like-btn') || window.innerWidth > 1024) return;
            playerBar.classList.add('expanded');
        });

        if (mobileHeader) {
            mobileHeader.addEventListener('click', () => {
                playerBar.classList.remove('expanded');
            });
        }

        // 풀스크린 스와이프 제스처 (아래로 쓸어내려 닫기 + 좌우 스와이프로 이전/다음 곡 전환)
        let touchStartX = 0;
        let touchStartY = 0;
        let touchCurrentX = 0;
        let touchCurrentY = 0;
        let swipeAxis = null; // 'x' | 'y' | null
        const coverContainer = document.getElementById('player-cover-container');

        playerBar.addEventListener('touchstart', (e) => {
            if (!playerBar.classList.contains('expanded')) return;
            if (e.touches.length !== 1) return;

            // 가사창, 진행 바, 볼륨 바, 버튼 조작 시 스와이프 제스처 무시
            if (
                e.target.closest('#lyrics-panel') ||
                e.target.closest('.lyrics-content') ||
                e.target.closest('#progress-container') ||
                e.target.closest('.volume-slider-container') ||
                e.target.closest('button') ||
                e.target.closest('input')
            ) return;

            touchStartX = e.touches[0].clientX;
            touchStartY = e.touches[0].clientY;
            touchCurrentX = touchStartX;
            touchCurrentY = touchStartY;
            swipeAxis = null;
        }, { passive: true });

        playerBar.addEventListener('touchmove', (e) => {
            if (!playerBar.classList.contains('expanded') || (touchStartX === 0 && touchStartY === 0)) return;
            if (e.touches.length !== 1) return;

            touchCurrentX = e.touches[0].clientX;
            touchCurrentY = e.touches[0].clientY;
            const diffX = touchCurrentX - touchStartX;
            const diffY = touchCurrentY - touchStartY;

            // 일정 거리(10px) 이상 움직였을 때 가로/세로 축 고정
            if (!swipeAxis) {
                if (Math.abs(diffX) < 10 && Math.abs(diffY) < 10) return;
                swipeAxis = Math.abs(diffX) > Math.abs(diffY) ? 'x' : 'y';
            }

            if (swipeAxis === 'y') {
                // 아래로 끌어내리는 경우에만 닫기 애니메이션 작동
                if (diffY > 0) {
                    playerBar.style.transform = `translateY(${diffY}px)`;
                    playerBar.style.transition = 'none';
                }
            } else if (swipeAxis === 'x' && coverContainer) {
                // 좌우 스와이프: 커버가 손가락을 따라 살짝 이동하며 곡 전환 예고
                const clampedX = Math.max(-140, Math.min(140, diffX * 0.55));
                const opacity = Math.max(0.55, 1 - Math.abs(clampedX) / 260);
                coverContainer.style.transition = 'none';
                coverContainer.style.transform = `translateX(${clampedX}px)`;
                coverContainer.style.opacity = `${opacity}`;
            }
        }, { passive: true });

        const finishSwipe = () => {
            if (!playerBar.classList.contains('expanded') || (touchStartX === 0 && touchStartY === 0)) return;

            const diffX = touchCurrentX - touchStartX;
            const diffY = touchCurrentY - touchStartY;

            // 인라인 스타일 원복 (CSS 트랜지션 재활성화)
            playerBar.style.transition = '';
            playerBar.style.transform = '';
            if (coverContainer) {
                coverContainer.style.transition = '';
                coverContainer.style.transform = '';
                coverContainer.style.opacity = '';
            }

            if (swipeAxis === 'y' && diffY > 120) {
                playerBar.classList.remove('expanded');
            } else if (swipeAxis === 'x' && Math.abs(diffX) > 70) {
                if (diffX < 0) {
                    this.next();
                } else {
                    this.prev();
                }
            }

            touchStartX = 0;
            touchStartY = 0;
            swipeAxis = null;
        };

        playerBar.addEventListener('touchend', finishSwipe);
        playerBar.addEventListener('touchcancel', finishSwipe);

        // 재생 속도 버튼
        document.getElementById('btn-speed').addEventListener('click', () => this.cycleSpeed());

        // 키보드 단축키
        this._bindKeyboard();
        this._setupMediaSession();
        this._bindSleepTimer();

        // ─── LRC 가사 싱크 미세조정 ───
        const syncPanel = document.getElementById('lrc-sync-controls');
        if (syncPanel) {
            syncPanel.querySelectorAll('.btn-lrc-offset').forEach(btn => {
                btn.addEventListener('click', () => {
                    const song = this.currentSong();
                    if (!song || !this.isLrcMode) return;

                    const delta = parseFloat(btn.dataset.offset);
                    const currentOffset = this._getCurrentLrcOffset();
                    let newOffset = parseFloat((currentOffset + delta).toFixed(1));
                    
                    // 최대 ±10초 한계 설정
                    newOffset = Math.max(-10, Math.min(10, newOffset));

                    const songOffsetKey = `mp-lrc-offset-song-${song.id}`;
                    localStorage.setItem(songOffsetKey, newOffset);

                    this._updateLrcOffsetUI(newOffset);
                    this._syncLyrics(this.audio.currentTime + newOffset);
                    
                    if (window.App) App.showToast(`가사 싱크를 ${newOffset > 0 ? '+' : ''}${newOffset}초 조절했습니다`);
                });
            });

            const resetBtn = document.getElementById('btn-lrc-offset-reset');
            if (resetBtn) {
                resetBtn.addEventListener('click', () => {
                    const song = this.currentSong();
                    if (!song || !this.isLrcMode) return;

                    const songOffsetKey = `mp-lrc-offset-song-${song.id}`;
                    localStorage.removeItem(songOffsetKey);

                    this._updateLrcOffsetUI(0.0);
                    this._syncLyrics(this.audio.currentTime);
                    
                    if (window.App) App.showToast('가사 싱크를 초기화했습니다');
                });
            }
        }
    },

    // ─── 키보드 단축키 ───

    _bindKeyboard() {
        document.addEventListener('keydown', (e) => {
            // Ctrl+F / Cmd+F: 상단 검색창으로 즉시 이동 (모달이 열려 있지 않을 때)
            if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === 'KeyF') {
                const openModal = document.querySelector('.dialog-overlay:not(.hidden)');
                const searchInput = document.getElementById('search-input');
                if (!openModal && searchInput) {
                    e.preventDefault();
                    searchInput.focus();
                    searchInput.select();
                }
                return;
            }

            // 입력 필드에 포커스되어 있으면 일반 단축키 무시
            const tag = e.target.tagName.toLowerCase();
            if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable) {
                if (e.code === 'Escape' && e.target.id === 'search-input') {
                    e.target.blur();
                }
                return;
            }

            // ? 키: 단축키 도움말 토글
            if (e.key === '?') {
                e.preventDefault();
                document.getElementById('shortcuts-modal').classList.toggle('hidden');
                return;
            }

            const hasModifier = e.ctrlKey || e.metaKey || e.altKey;

            switch (e.code) {
                case 'Space':       // 스페이스: 재생/일시정지
                    if (hasModifier) return;
                    e.preventDefault();
                    this.togglePlay();
                    break;
                case 'ArrowLeft':   // ←: 5초 되감기 / Shift+←: 이전 곡
                    if (hasModifier) return;
                    e.preventDefault();
                    if (e.shiftKey) {
                        this.prev();
                    } else if (this.audio.src) {
                        const minStart = this._getEffectiveStartTime(this.currentSong());
                        this.audio.currentTime = Math.max(minStart, this.audio.currentTime - 5);
                    }
                    break;
                case 'ArrowRight':  // →: 5초 빨리감기 / Shift+→: 다음 곡
                    if (hasModifier) return;
                    e.preventDefault();
                    if (e.shiftKey) {
                        this.next();
                    } else if (this.audio.src) {
                        const maxEnd = this._getEffectiveStopTime(this.currentSong(), this.audio.duration || 0);
                        this.audio.currentTime = Math.min(maxEnd, this.audio.currentTime + 5);
                    }
                    break;
                case 'ArrowUp':     // ↑: 볼륨 올리기
                    if (hasModifier) return;
                    e.preventDefault();
                    this.setVolume(this.volume + 0.05);
                    break;
                case 'ArrowDown':   // ↓: 볼륨 내리기
                    if (hasModifier) return;
                    e.preventDefault();
                    this.setVolume(this.volume - 0.05);
                    break;
                case 'KeyM':        // M: 음소거
                    if (hasModifier) return;
                    this.toggleMute();
                    break;
                case 'KeyR':        // R: 반복 모드 토글
                    if (hasModifier) return;
                    this.toggleRepeat();
                    if (window.App) {
                        const modeLabels = { none: '반복 안 함', all: '전체 반복', one: '한 곡 반복' };
                        App.showToast(`반복 모드: ${modeLabels[this.repeatMode]}`);
                    }
                    break;
                case 'KeyS':        // S: 셔플 재생 토글
                    if (hasModifier) return;
                    this.toggleShuffle();
                    if (window.App) {
                        App.showToast(this.isShuffle ? '셔플 재생 ON 🔀' : '셔플 재생 OFF');
                    }
                    break;
                case 'KeyN':        // Shift+N: 다음 곡
                    if (!hasModifier && e.shiftKey) {
                        this.next();
                    }
                    break;
                case 'KeyP':        // Shift+P: 이전 곡
                    if (!hasModifier && e.shiftKey) {
                        this.prev();
                    }
                    break;
                case 'Escape':      // ESC: 모달 닫기
                    document.getElementById('shortcuts-modal').classList.add('hidden');
                    break;
            }
        });
        
        // 버튼 닫기 연동
        document.getElementById('btn-close-shortcuts').addEventListener('click', () => {
            document.getElementById('shortcuts-modal').classList.add('hidden');
        });
        document.getElementById('btn-shortcuts-ok').addEventListener('click', () => {
            document.getElementById('shortcuts-modal').classList.add('hidden');
        });
    },

    // ─── OS 미디어 세션 연동 (Media Session API) ───

    _setupMediaSession() {
        if (!('mediaSession' in navigator)) return;

        navigator.mediaSession.setActionHandler('play', () => this.togglePlay());
        navigator.mediaSession.setActionHandler('pause', () => this.togglePlay());
        navigator.mediaSession.setActionHandler('previoustrack', () => this.prev());
        navigator.mediaSession.setActionHandler('nexttrack', () => this.next());
        navigator.mediaSession.setActionHandler('seekbackward', () => {
            if (this.audio.src) this.audio.currentTime = Math.max(0, this.audio.currentTime - 10);
        });
        navigator.mediaSession.setActionHandler('seekforward', () => {
            if (this.audio.src) this.audio.currentTime = Math.min(this.audio.duration, this.audio.currentTime + 10);
        });
    },

    _updateMediaSession(song) {
        if (!('mediaSession' in navigator) || !song) return;

        navigator.mediaSession.metadata = new MediaMetadata({
            title: song.title || '알 수 없는 곡',
            artist: song.artist || '알 수 없는 아티스트',
            album: song.album || '',
            artwork: [
                { src: `/api/songs/${song.id}/cover`, sizes: '512x512', type: 'image/jpeg' }
            ]
        });
    },

    // ─── 재생 제어 ───

    async play(song, queue = null, index = 0) {
        // 이전 곡의 '재생 위치 기억' 저장 (다른 곡으로 전환되기 직전)
        if (this._playingSong && song && this._playingSong.id !== song.id) {
            this._saveRememberedPosition(this._playingSong, true);
        }

        if (queue) {
            this.queue = [...queue];
            this.currentIndex = index;
            if (this.isShuffle) {
                this._buildShuffleOrder();
            }
        }

        if (!song && this.queue.length > 0) {
            song = this.queue[this.currentIndex];
        }

        if (!song) return;

        this._playingSong = song;
        this._pendingSeekSongId = song.id;
        this._stopTimeTriggered = false;
        this._lastSavedPosTime = 0;

        const shouldFadeIn = this._isCrossfadingOut && this.crossfadeSeconds > 0;
        this._isCrossfadingOut = false;
        if (this._crossfadeInTimer) {
            clearInterval(this._crossfadeInTimer);
            this._crossfadeInTimer = null;
        }

        // 오디오 소스 설정
        this.audio.src = `/api/songs/${song.id}/stream`;
        this.audio.playbackRate = this.playbackRate;
        this.audio.volume = shouldFadeIn ? 0 : this.volume;
        this.audio.load();

        try {
            if (window.Equalizer) Equalizer.resume();
            this.applySongOptions(song);
            await this.audio.play();
            if (shouldFadeIn) {
                this._startCrossfadeIn();
            }
        } catch (e) {
            console.error('재생 시작 오류:', e);
            this.audio.volume = this.volume;
        }

        // UI 업데이트
        this._updateNowPlaying(song);
        this._updateQueuePanel();
        Library.highlightPlaying(song.id);

        // 재생 횟수 증가
        fetch(`/api/songs/${song.id}/play`, { method: 'POST' });

        // 동적 색상 변경
        if (song.dominant_color) {
            ColorTheme.setColor(song.dominant_color);
        }

        // OS 미디어 세션 메타데이터 업데이트
        this._updateMediaSession(song);

        // 미니 플레이어 즉시 동기화
        if (window.MiniPlayer && MiniPlayer.pipWindow) {
            MiniPlayer._updateMeta();
            MiniPlayer._updatePlayPause();
        }
    },

    togglePlay() {
        if (!this.audio.src) return;

        if (this.isPlaying) {
            // Soft Pause: 0.3초 동안 볼륨 서서히 줄인 후 정지
            this._softFade('out', () => {
                this.audio.pause();
                this.audio.volume = this.volume; // 볼륨 원복
            });
        } else {
            // Soft Play: 볼륨 0에서 시작하여 0.3초 동안 서서히 올림
            this.audio.volume = 0;
            this.audio.play();
            this._softFade('in');
        }
    },

    // 부드러운 볼륨 페이드 (in: 올리기, out: 내리기)
    _softFade(direction, callback) {
        const duration = 300; // ms
        const steps = 15;
        const interval = duration / steps;
        const targetVol = direction === 'in' ? this.volume : 0;
        const startVol = direction === 'in' ? 0 : this.volume;
        let step = 0;

        const timer = setInterval(() => {
            step++;
            const progress = step / steps;
            // ease-out 커브로 자연스럽게
            const eased = direction === 'in' 
                ? 1 - Math.pow(1 - progress, 2)
                : Math.pow(1 - progress, 2);
            this.audio.volume = startVol + (targetVol - startVol) * (direction === 'in' ? eased : 1 - eased);

            if (step >= steps) {
                clearInterval(timer);
                this.audio.volume = targetVol;
                if (callback) callback();
            }
        }, interval);
    },

    next() {
        if (this.queue.length === 0) return;

        if (this.repeatMode === 'one') {
            this._stopTimeTriggered = false;
            this.audio.currentTime = this._getEffectiveStartTime(this.currentSong());
            this.audio.play();
            return;
        }

        if (this.isShuffle) {
            // shuffleOrder가 비어있는데 큐에 다른 곡이 있다면 즉시 생성
            if (this.shuffleOrder.length === 0 && this.queue.length > 1) {
                this._buildShuffleOrder();
            }
            // shuffleOrder 리스트를 따라 다음 위치로 이동
            const nextPos = this.shufflePos + 1;
            if (nextPos >= this.shuffleOrder.length) {
                if (this.repeatMode === 'all') {
                    // 전체 반복: 순서 다시 섞기
                    this._buildShuffleOrder();
                    this.shufflePos = 0;
                } else {
                    this.audio.pause();
                    return;
                }
            } else {
                this.shufflePos = nextPos;
            }
            if (this.shuffleOrder.length === 0) {
                this.audio.pause();
                return;
            }
            const nextIndex = this.shuffleOrder[this.shufflePos];
            this.currentIndex = nextIndex;
            this.play(this.queue[nextIndex]);
        } else {
            let nextIndex = this.currentIndex + 1;
            if (nextIndex >= this.queue.length) {
                if (this.repeatMode === 'all') {
                    nextIndex = 0;
                } else {
                    this.audio.pause();
                    return;
                }
            }
            this.currentIndex = nextIndex;
            this.play(this.queue[nextIndex]);
        }
    },

    prev() {
        if (this.queue.length === 0) return;

        const startTime = this._getEffectiveStartTime(this.currentSong());

        // 시작 시점 이후 3초 이상 재생했으면 시작 시점으로 되감기
        if (this.audio.currentTime > startTime + 3) {
            this._stopTimeTriggered = false;
            this.audio.currentTime = startTime;
            return;
        }

        if (this.isShuffle) {
            // shuffleOrder에서 역방향 이동
            const prevPos = this.shufflePos - 1;
            if (prevPos < 0) {
                // 시작에 도달하면 현재 곡 시작 시점으로 복귀
                this._stopTimeTriggered = false;
                this.audio.currentTime = startTime;
                return;
            }
            this.shufflePos = prevPos;
            const prevIndex = this.shuffleOrder[this.shufflePos];
            this.currentIndex = prevIndex;
            this.play(this.queue[prevIndex]);
        } else {
            let prevIndex = this.currentIndex - 1;
            if (prevIndex < 0) {
                if (this.repeatMode === 'all') {
                    prevIndex = this.queue.length - 1;
                } else {
                    prevIndex = 0;
                }
            }
            this.currentIndex = prevIndex;
            this.play(this.queue[prevIndex]);
        }
    },

    // ─── 큐 관리 ───

        // 큐에 곡 추가 시 셔플 순서에도 반영
        playNext(song) {
            const insertIndex = this.currentIndex + 1;
            this.queue.splice(insertIndex, 0, song);
            if (this.isShuffle) {
                this._buildShuffleOrder();
            }
            this._updateQueuePanel();
            App.showToast(`"${song.title}" — 바로 다음에 재생됩니다`);
        },

        playLast(song) {
            this.queue.push(song);
            if (this.isShuffle) {
                this._buildShuffleOrder();
            }
            this._updateQueuePanel();
            App.showToast(`"${song.title}" — 맨 나중에 재생됩니다`);
        },

    currentSong() {
        if (this.currentIndex >= 0 && this.currentIndex < this.queue.length) {
            return this.queue[this.currentIndex];
        }
        return null;
    },

    // ─── 셔플/반복 ───

    toggleShuffle() {
        this.isShuffle = !this.isShuffle;
        document.getElementById('btn-shuffle').classList.toggle('active', this.isShuffle);
        localStorage.setItem('mp-shuffle', this.isShuffle);
        if (this.isShuffle) {
            this._buildShuffleOrder();
        } else {
            this.shuffleOrder = [];
            this.shufflePos = -1;
        }
        this._updateQueuePanel();
    },

    // Fisher-Yates 셔플로 현재 곡 및 '임의 재생 동안에 건너뛰기' 곡 제외한 순서 섞기
    _buildShuffleOrder() {
        const indices = [];
        for (let i = 0; i < this.queue.length; i++) {
            if (i === this.currentIndex) continue;
            if (this.queue[i] && this.queue[i].skip_when_shuffling) continue;
            indices.push(i);
        }
        // Fisher-Yates 알고리즘
        for (let i = indices.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [indices[i], indices[j]] = [indices[j], indices[i]];
        }
        this.shuffleOrder = indices;
        this.shufflePos = -1;
    },

    toggleRepeat() {
        const modes = ['none', 'all', 'one'];
        const currentIdx = modes.indexOf(this.repeatMode);
        this.repeatMode = modes[(currentIdx + 1) % modes.length];
        localStorage.setItem('mp-repeat', this.repeatMode);
        this._updateRepeatUI();
    },

    toggleMute() {
        this.isMuted = !this.isMuted;
        this.audio.muted = this.isMuted;
        document.getElementById('icon-volume-on').classList.toggle('hidden', this.isMuted);
        document.getElementById('icon-volume-off').classList.toggle('hidden', !this.isMuted);
    },

    setVolume(vol) {
        this.volume = Math.max(0, Math.min(1, vol));
        this.audio.volume = this.volume;
        localStorage.setItem('mp-volume', this.volume);
        this._updateVolumeUI();

        if (this.volume > 0 && this.isMuted) {
            this.isMuted = false;
            this.audio.muted = false;
            document.getElementById('icon-volume-on').classList.remove('hidden');
            document.getElementById('icon-volume-off').classList.add('hidden');
        }
    },

    // ─── 재생 속도 ───

    cycleSpeed() {
        const currentIdx = this.speedOptions.indexOf(this.playbackRate);
        const nextIdx = (currentIdx + 1) % this.speedOptions.length;
        this.playbackRate = this.speedOptions[nextIdx];
        this.audio.playbackRate = this.playbackRate;
        localStorage.setItem('mp-speed', this.playbackRate);
        this._updateSpeedUI();
        App.showToast(`재생 속도: ${this.playbackRate}x`);
    },

    _updateSpeedUI() {
        const label = document.getElementById('speed-label');
        label.textContent = `${this.playbackRate}x`;
        const btn = document.getElementById('btn-speed');
        btn.classList.toggle('active', this.playbackRate !== 1.0);
    },

    // ─── 내부 함수 ───

    _onTrackEnd() {
        // 끝까지 들은 곡의 기억된 위치는 초기화 (다음에 처음부터 재생)
        this._clearRememberedPosition(this._playingSong || this.currentSong());

        if (this._sleepEndOfTrack) {
            this._cancelSleepTimer();
            this.audio.pause();
            if (window.App) App.showToast('취침 타이머: 현재 곡 재생 후 정지되었습니다 🌙');
            return;
        }
        if (this.repeatMode === 'one') {
            this._stopTimeTriggered = false;
            this.audio.currentTime = this._getEffectiveStartTime(this.currentSong());
            this.audio.play();
        } else {
            this.next();
        }
    },

    _updateProgress() {
        const current = this.audio.currentTime;
        const total = this.audio.duration || 0;
        const pct = total > 0 ? (current / total) * 100 : 0;

        document.getElementById('progress-fill').style.width = `${pct}%`;
        document.getElementById('progress-thumb').style.left = `${pct}%`;
        document.getElementById('current-time').textContent = this._formatTime(current);
    },

    _updatePlayButton() {
        document.getElementById('icon-play').classList.toggle('hidden', this.isPlaying);
        document.getElementById('icon-pause').classList.toggle('hidden', !this.isPlaying);
    },

    _updateRepeatUI() {
        const btn = document.getElementById('btn-repeat');
        btn.classList.toggle('active', this.repeatMode !== 'none');
        btn.setAttribute('data-mode', this.repeatMode);

        if (this.repeatMode === 'one') {
            btn.title = '한 곡 반복';
        } else if (this.repeatMode === 'all') {
            btn.title = '전체 반복';
        } else {
            btn.title = '반복 안 함';
        }
    },

    _updateVolumeUI() {
        const pct = this.volume * 100;
        document.getElementById('volume-fill').style.width = `${pct}%`;
        document.getElementById('volume-thumb').style.left = `${pct}%`;
    },

    _updateNowPlaying(song) {
        const cover = document.getElementById('player-cover');
        const noCover = document.querySelector('.player-no-cover');
        const title = document.getElementById('player-title');
        const artist = document.getElementById('player-artist');
        const likeBtn = document.getElementById('player-like-btn');

        title.textContent = song.title || '알 수 없는 곡';
        artist.textContent = song.artist || '알 수 없는 아티스트';

        // 커버
        cover.crossOrigin = "Anonymous";
        cover.src = `/api/songs/${song.id}/cover`;
        cover.onload = () => {
            cover.classList.add('visible');
            noCover.style.display = 'none';

            // 다이나믹 컬러 테마 적용 (5단계)
            if (window.ColorTheme) {
                const hexColor = ColorTheme.extractFromImage(cover);
                if (hexColor) {
                    ColorTheme.setColor(hexColor);
                } else {
                    ColorTheme.reset();
                }
            }
        };
        cover.onerror = () => {
            cover.classList.remove('visible');
            noCover.style.display = 'flex';
            if (window.ColorTheme) ColorTheme.reset();
        };

        // 좋아요
        likeBtn.classList.toggle('liked', !!song.liked);
        const svg = likeBtn.querySelector('svg');
        svg.setAttribute('fill', song.liked ? 'var(--accent)' : 'none');

        // 비주얼라이저 연동
        if (window.Visualizer && Visualizer.isActive) {
            Visualizer._updateBackground();
        }

        // 가사 패널 업데이트
        if (!document.getElementById('lyrics-panel').classList.contains('hidden')) {
            this._updateLyricsPanel();
        }

        // 페이지 제목
        document.title = `${song.title} — ${song.artist} | Mond Play`;

        // MediaSession API (윈도우 알림 / 미디어 키 연동)
        this._updateMediaSession(song);
    },

    _updateMediaSession(song) {
        if (!('mediaSession' in navigator)) return;

        navigator.mediaSession.metadata = new MediaMetadata({
            title: song.title || '알 수 없는 곡',
            artist: song.artist || '알 수 없는 아티스트',
            album: song.album || '',
            artwork: [{
                src: `/api/songs/${song.id}/cover`,
                sizes: '500x500',
                type: 'image/jpeg'
            }]
        });

        navigator.mediaSession.setActionHandler('play', () => this.togglePlay());
        navigator.mediaSession.setActionHandler('pause', () => this.togglePlay());
        navigator.mediaSession.setActionHandler('previoustrack', () => this.prev());
        navigator.mediaSession.setActionHandler('nexttrack', () => this.next());
        navigator.mediaSession.setActionHandler('seekbackward', () => {
            this.audio.currentTime = Math.max(0, this.audio.currentTime - 10);
        });
        navigator.mediaSession.setActionHandler('seekforward', () => {
            this.audio.currentTime = Math.min(this.audio.duration, this.audio.currentTime + 10);
        });
    },

    // ─── LRC 가사 파싱 ───

    /**
     * LRC 텍스트를 파싱합니다.
     * LRC 형식: [mm:ss.xx]가사텍스트  또는  [mm:ss]가사텍스트
     * 타임코드가 없으면 일반 텍스트로 처리합니다.
     * @returns {boolean} LRC 모드 여부
     */
    _parseLRC(text) {
        if (!text) return false;

        const lines = [];
        const lrcPattern = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\](.*)/;
        let hasTimestamp = false;

        text.split('\n').forEach(line => {
            line = line.trim();
            if (!line) return;

            const match = line.match(lrcPattern);
            if (match) {
                hasTimestamp = true;
                const mins = parseInt(match[1]);
                const secs = parseInt(match[2]);
                const ms = match[3] ? parseInt(match[3].padEnd(3, '0')) : 0;
                const time = mins * 60 + secs + ms / 1000;
                const text = match[4].trim();

                // 메타데이터 태그([ti:], [ar:] 등)는 건너뜀
                if (!line.match(/^\[(ti|ar|al|by|offset|re|ve):/i)) {
                    lines.push({ time, text });
                }
            } else if (!hasTimestamp) {
                // 타임코드 없는 일반 텍스트 줄
                lines.push({ time: -1, text: line });
            }
        });

        // 시간순 정렬
        if (hasTimestamp) {
            lines.sort((a, b) => a.time - b.time);
        }

        this.lrcLines = lines;
        this.isLrcMode = hasTimestamp;
        this.currentLrcIndex = -1;
        return hasTimestamp;
    },

    /**
     * 현재 재생 시간에 맞는 가사 줄을 하이라이트합니다.
     */
    _syncLyrics(currentTime) {
        if (!this.lrcLines.length) return;

        // 현재 시간에 해당하는 가사 인덱스 찾기
        let activeIndex = -1;
        for (let i = 0; i < this.lrcLines.length; i++) {
            if (this.lrcLines[i].time <= currentTime) {
                activeIndex = i;
            } else {
                break;
            }
        }

        if (activeIndex === this.currentLrcIndex) return;
        this.currentLrcIndex = activeIndex;

        // 모든 줄 상태 업데이트
        const container = document.getElementById('lyrics-content');
        const lines = container.querySelectorAll('.lrc-line');

        lines.forEach((line, idx) => {
            line.classList.remove('lrc-active', 'lrc-past', 'lrc-future');
            if (idx < activeIndex) {
                line.classList.add('lrc-past');
            } else if (idx === activeIndex) {
                line.classList.add('lrc-active');
            } else {
                line.classList.add('lrc-future');
            }
        });

        // 활성 줄을 중앙으로 부드럽게 스크롤
        if (activeIndex >= 0 && lines[activeIndex]) {
            const activeLine = lines[activeIndex];
            const containerRect = container.getBoundingClientRect();
            const lineRect = activeLine.getBoundingClientRect();
            const scrollTarget = container.scrollTop
                + (lineRect.top - containerRect.top)
                - containerRect.height / 2
                + lineRect.height / 2;

            container.scrollTo({
                top: scrollTarget,
                behavior: 'smooth'
            });
        }
    },

    /**
     * 가사 패널을 렌더링합니다.
     * LRC 포맷이면 줄별 DOM 요소로, 아니면 일반 텍스트로 표시합니다.
     */
    _updateLyricsPanel() {
        const song = this.currentSong();
        const container = document.getElementById('lyrics-content');

        if (!song || !song.lyrics) {
            this.lrcLines = [];
            this.isLrcMode = false;
            container.innerHTML = '<p class="lyrics-placeholder">가사가 없습니다</p>';
            return;
        }

        const isLrc = this._parseLRC(song.lyrics);

        if (isLrc) {
            // LRC 모드: 줄별 요소 생성
            container.innerHTML = '<div class="lrc-lines-wrapper"></div>';
            const wrapper = container.querySelector('.lrc-lines-wrapper');

            // 상단 여백 (첫 줄이 중앙에 오도록)
            const spacer = document.createElement('div');
            spacer.className = 'lrc-spacer';
            wrapper.appendChild(spacer);

            this.lrcLines.forEach((line, idx) => {
                const el = document.createElement('div');
                el.className = 'lrc-line lrc-future';
                el.textContent = line.text || '';
                el.dataset.time = line.time;
                el.dataset.index = idx;

                // 가사 줄 클릭 → 해당 시간으로 탐색
                el.addEventListener('click', () => {
                    if (line.time >= 0) {
                        this.audio.currentTime = line.time;
                        this._syncLyrics(line.time);
                    }
                });

                wrapper.appendChild(el);
            });

            // 하단 여백
            const spacerBottom = document.createElement('div');
            spacerBottom.className = 'lrc-spacer';
            wrapper.appendChild(spacerBottom);

            // 현재 시간 기준으로 즉시 싱크 (오프셋 반영)
            this._syncLyrics(this.audio.currentTime + this._getCurrentLrcOffset());

            // LRC 모드 안내 배지
            const badge = document.createElement('div');
            badge.className = 'lrc-badge';
            badge.textContent = 'LRC 싱크 가사';
            container.appendChild(badge);

            // LRC 싱크 컨트롤러 표시 및 현재 오프셋 적용
            const syncControls = document.getElementById('lrc-sync-controls');
            if (syncControls) {
                syncControls.classList.remove('hidden');
                this._updateLrcOffsetUI(this._getCurrentLrcOffset());
            }
        } else {
            // 일반 텍스트 가사
            this.isLrcMode = false;
            const escaped = this._escapeHtml(song.lyrics);
            container.innerHTML = '<div class="plain-lyrics"><pre class="plain-lyrics-pre">' +
                escaped +
                '</pre></div>';

            const syncControls = document.getElementById('lrc-sync-controls');
            if (syncControls) {
                syncControls.classList.add('hidden');
            }
        }
    },

    _updateQueuePanel() {
        const currentEl = document.getElementById('queue-current');
        const listEl = document.getElementById('queue-list');

        // 셔플 모드에서 shuffleOrder가 아직 안 만들어졌으면 생성
        if (this.isShuffle && this.shuffleOrder.length === 0 && this.queue.length > 1) {
            this._buildShuffleOrder();
        }

        // 현재 재생 중
        const song = this.currentSong();
        if (song) {
            currentEl.innerHTML = this._renderQueueItem(song, true, this.currentIndex);
        } else {
            currentEl.innerHTML = '<p style="color: var(--text-tertiary); font-size: 12px;">재생 중인 곡이 없습니다</p>';
        }

        // 다음 재생 목록
        let html = '';
        if (this.isShuffle) {
            // 셀플 모드: shufflePos 이후의 나머지 shuffleOrder 순서를 표시
            const startPos = this.shufflePos + 1;
            for (let p = startPos; p < this.shuffleOrder.length && p < startPos + 50; p++) {
                const qIdx = this.shuffleOrder[p];
                html += this._renderQueueItem(this.queue[qIdx], false, qIdx);
            }
        } else {
            // 일반 모드: currentIndex 이후 순서대로 표시
            for (let i = this.currentIndex + 1; i < this.queue.length && i < this.currentIndex + 51; i++) {
                html += this._renderQueueItem(this.queue[i], false, i);
            }
        }
        listEl.innerHTML = html || '<p style="color: var(--text-tertiary); font-size: 12px; padding: 8px;">다음에 재생할 곡이 없습니다</p>';
        
        this._bindQueueDragAndDrop();
    },

    _renderQueueItem(song, isCurrent, index) {
        return `
            <div class="queue-item ${isCurrent ? 'current' : ''}" data-id="${song.id}" data-index="${index}" ${!isCurrent ? 'draggable="true"' : ''}>
                <img src="/api/songs/${song.id}/cover" alt="" onerror="this.style.display='none'">
                <div class="queue-item-info">
                    <div class="queue-item-title">${this._escapeHtml(song.title)}</div>
                    <div class="queue-item-artist">${this._escapeHtml(song.artist)}</div>
                </div>
            </div>
        `;
    },

    _bindQueueDragAndDrop() {
        const listEl = document.getElementById('queue-list');
        const items = listEl.querySelectorAll('.queue-item');
        
        items.forEach(item => {
            // ── 클릭 / 더블클릭으로 바로 재생 ──
            item.addEventListener('dblclick', () => this._playQueueItemByIndex(parseInt(item.dataset.index)));
            item.addEventListener('click', () => {
                if (window.innerWidth <= 1024) {
                    this._playQueueItemByIndex(parseInt(item.dataset.index));
                }
            });

            item.addEventListener('dragstart', (e) => {
                e.dataTransfer.setData('text/plain', item.dataset.index);
                e.dataTransfer.effectAllowed = 'move';
                item.classList.add('dragging');
            });
            
            item.addEventListener('dragend', () => {
                item.classList.remove('dragging');
                items.forEach(el => el.classList.remove('drag-over', 'drag-over-bottom'));
            });
            
            item.addEventListener('dragover', (e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                const rect = item.getBoundingClientRect();
                const midY = rect.top + rect.height / 2;
                if (e.clientY < midY) {
                    item.classList.add('drag-over');
                    item.classList.remove('drag-over-bottom');
                } else {
                    item.classList.remove('drag-over');
                    item.classList.add('drag-over-bottom');
                }
            });
            
            item.addEventListener('dragleave', () => {
                item.classList.remove('drag-over', 'drag-over-bottom');
            });
            
            item.addEventListener('drop', (e) => {
                e.preventDefault();
                item.classList.remove('drag-over', 'drag-over-bottom');
                
                const dragIndex = parseInt(e.dataTransfer.getData('text/plain'));
                const dropIndex = parseInt(item.dataset.index);
                
                if (dragIndex === dropIndex) return;
                
                const draggedSong = this.queue.splice(dragIndex, 1)[0];
                const rect = item.getBoundingClientRect();
                const midY = rect.top + rect.height / 2;
                
                let insertIndex = e.clientY < midY ? dropIndex : dropIndex + 1;
                if (dragIndex < insertIndex) insertIndex--; // 배열 당김 보정
                
                this.queue.splice(insertIndex, 0, draggedSong);
                this._updateQueuePanel();
            });
        });
    },

    // 큐 패널에서 특정 인덱스(queue index)의 곡을 클릭했을 때 바로 재생
    _playQueueItemByIndex(queueIndex) {
        if (queueIndex < 0 || queueIndex >= this.queue.length) return;

        if (this.isShuffle) {
            // shuffleOrder에서 클릭한 queueIndex가 몇 번째 위치인지 찾아 shufflePos 동기화
            const posInOrder = this.shuffleOrder.indexOf(queueIndex);
            if (posInOrder !== -1) {
                this.shufflePos = posInOrder;
            }
        }

        this.currentIndex = queueIndex;
        this.play(this.queue[queueIndex]);
    },

    async _toggleLike(songId) {
        const res = await fetch(`/api/songs/${songId}/like`, { method: 'POST' });
        const data = await res.json();

        // 큐의 곡 데이터도 업데이트
        const song = this.queue.find(s => s.id === songId);
        if (song) {
            song.liked = data.liked;
            song.disliked = 0;
        }

        // UI 업데이트
        const likeBtn = document.getElementById('player-like-btn');
        likeBtn.classList.toggle('liked', !!data.liked);
        const svg = likeBtn.querySelector('svg');
        svg.setAttribute('fill', data.liked ? 'var(--accent)' : 'none');

        // 리스트 아이템도 업데이트
        Library.updateSongLike(songId, data.liked);
    },

    // ─── 프로그래스 바 드래그 (마우스 + 터치 통합) ───

    _getClientX(e) {
        if (e.touches && e.touches.length > 0) return e.touches[0].clientX;
        if (e.changedTouches && e.changedTouches.length > 0) return e.changedTouches[0].clientX;
        return e.clientX;
    },

    _onProgressStart(e) {
        if (!this.audio.src) return;
        const isTouch = e.type === 'touchstart';
        if (isTouch) {
            e.preventDefault();
            e.stopPropagation();
        }

        const container = document.getElementById('progress-container');
        container.classList.add('dragging');
        this.isDragging = true;
        this._onProgressMove(e);

        const onMove = (moveEvent) => {
            if (isTouch) moveEvent.preventDefault();
            this._onProgressMove(moveEvent);
        };
        const onEnd = () => {
            this.isDragging = false;
            container.classList.remove('dragging');
            if (isTouch) {
                document.removeEventListener('touchmove', onMove);
                document.removeEventListener('touchend', onEnd);
                document.removeEventListener('touchcancel', onEnd);
            } else {
                document.removeEventListener('mousemove', onMove);
                document.removeEventListener('mouseup', onEnd);
            }
        };

        if (isTouch) {
            document.addEventListener('touchmove', onMove, { passive: false });
            document.addEventListener('touchend', onEnd);
            document.addEventListener('touchcancel', onEnd);
        } else {
            document.addEventListener('mousemove', onMove);
            document.addEventListener('mouseup', onEnd);
        }
    },

    _onProgressMove(e) {
        const container = document.getElementById('progress-container');
        const rect = container.getBoundingClientRect();
        if (!rect.width) return;

        const clientX = this._getClientX(e);
        const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        const time = pct * (this.audio.duration || 0);

        this.audio.currentTime = time;
        document.getElementById('progress-fill').style.width = `${pct * 100}%`;
        document.getElementById('progress-thumb').style.left = `${pct * 100}%`;
        document.getElementById('current-time').textContent = this._formatTime(time);

        // 탐색 중 가사 싱크도 즉시 따라오도록 반영
        if (this.isLrcMode && !document.getElementById('lyrics-panel').classList.contains('hidden')) {
            this._syncLyrics(time + this._getCurrentLrcOffset());
        }
    },

    // ─── 볼륨 바 드래그 (마우스 + 터치 통합) ───

    _onVolumeStart(e) {
        const isTouch = e.type === 'touchstart';
        if (isTouch) {
            e.preventDefault();
            e.stopPropagation();
        }

        this._onVolumeMove(e);

        const onMove = (moveEvent) => {
            if (isTouch) moveEvent.preventDefault();
            this._onVolumeMove(moveEvent);
        };
        const onEnd = () => {
            if (isTouch) {
                document.removeEventListener('touchmove', onMove);
                document.removeEventListener('touchend', onEnd);
                document.removeEventListener('touchcancel', onEnd);
            } else {
                document.removeEventListener('mousemove', onMove);
                document.removeEventListener('mouseup', onEnd);
            }
        };

        if (isTouch) {
            document.addEventListener('touchmove', onMove, { passive: false });
            document.addEventListener('touchend', onEnd);
            document.addEventListener('touchcancel', onEnd);
        } else {
            document.addEventListener('mousemove', onMove);
            document.addEventListener('mouseup', onEnd);
        }
    },

    _onVolumeMove(e) {
        const container = document.getElementById('volume-container');
        const rect = container.getBoundingClientRect();
        if (!rect.width) return;

        const clientX = this._getClientX(e);
        const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        this.setVolume(pct);
    },

    // ─── 유틸리티 ───

    _formatTime(seconds) {
        if (!seconds || isNaN(seconds)) return '0:00';
        const mins = Math.floor(seconds / 60);
        const secs = Math.floor(seconds % 60);
        return `${mins}:${secs.toString().padStart(2, '0')}`;
    },

    _escapeHtml(str) {
        if (!str) return '';
        const div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    },

    // ─── 취침 타이머 ───

    _sleepTimerId: null,
    _sleepFadeInterval: null,
    _sleepEndTime: null,
    _sleepStatusInterval: null,
    _sleepEndOfTrack: false,
    _originalVolume: 1,

    _bindSleepTimer() {
        const btn = document.getElementById('btn-sleep-timer');
        const menu = document.getElementById('sleep-timer-menu');
        if (!btn || !menu) return;

        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            menu.classList.toggle('hidden');
        });

        // 바깥 클릭 시 메뉴 닫기
        document.addEventListener('click', (e) => {
            if (!menu.contains(e.target) && e.target !== btn) {
                menu.classList.add('hidden');
            }
        });

        // '현재 곡 끝날 때' 옵션 클릭
        const eotOpt = menu.querySelector('.sleep-timer-option[data-mode="end-of-track"]');
        if (eotOpt) {
            eotOpt.addEventListener('click', () => {
                this._startSleepEndOfTrack();
                menu.classList.add('hidden');
            });
        }

        // 시간 옵션 클릭
        menu.querySelectorAll('.sleep-timer-option[data-minutes]').forEach(opt => {
            opt.addEventListener('click', () => {
                const minutes = parseInt(opt.dataset.minutes);
                this._startSleepTimer(minutes);
                menu.classList.add('hidden');
            });
        });

        // 해제 버튼
        const cancelBtn = document.getElementById('sleep-timer-cancel');
        if (cancelBtn) {
            cancelBtn.addEventListener('click', () => {
                this._cancelSleepTimer();
                menu.classList.add('hidden');
            });
        }
    },

    _startSleepEndOfTrack() {
        this._cancelSleepTimer();
        this._sleepEndOfTrack = true;

        const btn = document.getElementById('btn-sleep-timer');
        const cancelBtn = document.getElementById('sleep-timer-cancel');
        const statusEl = document.getElementById('sleep-timer-status');

        btn.classList.add('timer-active');
        cancelBtn.classList.remove('hidden');
        statusEl.classList.remove('hidden');
        statusEl.textContent = '현재 곡 종료 시 정지';

        if (window.App) App.showToast('취침 타이머: 현재 곡이 끝나면 음악이 정지됩니다 🌙');
    },

    _startSleepTimer(minutes) {
        this._cancelSleepTimer();

        this._originalVolume = this.volume;
        this._sleepEndTime = Date.now() + (minutes * 60 * 1000);

        const btn = document.getElementById('btn-sleep-timer');
        const cancelBtn = document.getElementById('sleep-timer-cancel');
        const statusEl = document.getElementById('sleep-timer-status');

        btn.classList.add('timer-active');
        cancelBtn.classList.remove('hidden');
        statusEl.classList.remove('hidden');

        // 남은 시간 표시 업데이트 (매 초)
        this._sleepStatusInterval = setInterval(() => {
            const remaining = Math.max(0, this._sleepEndTime - Date.now());
            const mins = Math.floor(remaining / 60000);
            const secs = Math.floor((remaining % 60000) / 1000);
            statusEl.textContent = `${mins}분 ${secs < 10 ? '0' : ''}${secs}초 남음`;
        }, 1000);

        // 페이드아웃 시작 시간 (마지막 30초)
        const fadeStart = Math.max(0, (minutes * 60 - 30) * 1000);

        this._sleepTimerId = setTimeout(() => {
            // 30초에 걸쳐 볼륨 서서히 감소
            const fadeSteps = 30;
            let step = 0;
            const volumeStep = this._originalVolume / fadeSteps;

            this._sleepFadeInterval = setInterval(() => {
                step++;
                const newVol = Math.max(0, this._originalVolume - (volumeStep * step));
                this.setVolume(newVol);

                if (step >= fadeSteps) {
                    clearInterval(this._sleepFadeInterval);
                    this.audio.pause();
                    this.setVolume(this._originalVolume);
                    this._cleanupSleepTimer();
                    if (window.App) App.showToast('취침 타이머: 음악이 정지되었습니다 🌙');
                }
            }, 1000);
        }, fadeStart);

        if (window.App) App.showToast(`취침 타이머: ${minutes}분 후 음악이 정지됩니다 🌙`);
    },

    _cancelSleepTimer() {
        if (this._sleepTimerId) clearTimeout(this._sleepTimerId);
        if (this._sleepFadeInterval) clearInterval(this._sleepFadeInterval);
        if (this._sleepStatusInterval) clearInterval(this._sleepStatusInterval);
        this._sleepTimerId = null;
        this._sleepFadeInterval = null;
        this._sleepStatusInterval = null;
        this._sleepEndTime = null;
        this._sleepEndOfTrack = false;
        this._cleanupSleepTimer();
    },

    _cleanupSleepTimer() {
        const btn = document.getElementById('btn-sleep-timer');
        const cancelBtn = document.getElementById('sleep-timer-cancel');
        const statusEl = document.getElementById('sleep-timer-status');
        if (btn) btn.classList.remove('timer-active');
        if (cancelBtn) cancelBtn.classList.add('hidden');
        if (statusEl) { statusEl.classList.add('hidden'); statusEl.textContent = ''; }
        this._sleepTimerId = null;
        this._sleepFadeInterval = null;
        this._sleepEndOfTrack = false;
        if (this._sleepStatusInterval) clearInterval(this._sleepStatusInterval);
        this._sleepStatusInterval = null;
    },

    // ─── LRC 싱크 헬퍼 함수 ───

    _getCurrentLrcOffset() {
        const song = this.currentSong();
        if (!song) return 0.0;
        
        // 곡별 오프셋 로드
        const songOffsetKey = `mp-lrc-offset-song-${song.id}`;
        const savedSongOffset = localStorage.getItem(songOffsetKey);
        if (savedSongOffset !== null) {
            return parseFloat(savedSongOffset);
        }
        
        // 없으면 기본 오프셋 로드 (추후 전역 설정 시 활용)
        const savedGlobalOffset = localStorage.getItem('mp-lrc-offset-global');
        return savedGlobalOffset !== null ? parseFloat(savedGlobalOffset) : 0.0;
    },

    _updateLrcOffsetUI(offset) {
        const valEl = document.getElementById('lrc-sync-offset-val');
        if (valEl) {
            const formatted = (offset > 0 ? '+' : '') + offset.toFixed(1) + 's';
            valEl.textContent = formatted;
        }
    },

    // ─── 곡별 옵션 (시작/중단, 위치 기억, 볼륨 보정, 곡별 EQ) ───

    _getEffectiveStartTime(song) {
        if (!song || !song.start_time) return 0;
        const val = parseFloat(song.start_time);
        return (!isNaN(val) && val > 0) ? val : 0;
    },

    _getEffectiveStopTime(song, duration) {
        const dur = duration || 0;
        if (!song || !song.stop_time || dur <= 0) return dur;
        const start = this._getEffectiveStartTime(song);
        const stop = parseFloat(song.stop_time);
        if (!isNaN(stop) && stop > start + 0.5 && stop < dur) {
            return stop;
        }
        return dur;
    },

    _saveRememberedPosition(song, force = false) {
        if (!song || !song.remember_position || !this.audio) return;
        const now = Date.now();
        if (!force && now - this._lastSavedPosTime < 2000) return;

        const current = this.audio.currentTime;
        const duration = this.audio.duration || 0;
        if (isNaN(current) || current <= 0 || duration <= 0) return;

        const stopTime = this._getEffectiveStopTime(song, duration);
        if (current < stopTime - 1) {
            localStorage.setItem(`mp-pos-song-${song.id}`, current.toFixed(1));
            this._lastSavedPosTime = now;
        }
    },

    _clearRememberedPosition(song) {
        if (!song) return;
        localStorage.removeItem(`mp-pos-song-${song.id}`);
    },

    applySongOptions(song) {
        if (!window.Equalizer) return;
        Equalizer.setSongVolumeAdjustment(song ? (song.volume_adjustment || 0) : 0);
        Equalizer.applySongPreset(song ? (song.equalizer || '') : '');
    },

    // ─── 스마트 크로스페이드 ───

    setCrossfade(seconds) {
        this.crossfadeSeconds = Math.max(0, Math.min(8, parseInt(seconds) || 0));
        localStorage.setItem('mp-crossfade', this.crossfadeSeconds);
        if (this.crossfadeSeconds === 0) {
            this._isCrossfadingOut = false;
            this.audio.volume = this.volume;
        }
    },

    _handleCrossfadeTimeUpdate() {
        if (this.crossfadeSeconds <= 0 || !this.isPlaying || this.isDragging) return;
        const duration = this.audio.duration;
        const current = this.audio.currentTime;
        const song = this.currentSong();
        const effectiveStart = this._getEffectiveStartTime(song);
        const effectiveEnd = this._getEffectiveStopTime(song, duration);
        if (!effectiveEnd || isNaN(effectiveEnd) || (effectiveEnd - effectiveStart) <= this.crossfadeSeconds * 2) return;

        const remaining = effectiveEnd - current;
        if (remaining <= this.crossfadeSeconds && remaining > 0.15) {
            this._isCrossfadingOut = true;
            const ratio = Math.max(0, Math.min(1, remaining / this.crossfadeSeconds));
            this.audio.volume = this.volume * ratio;
        } else if (remaining <= 0.15 && this._isCrossfadingOut) {
            // 자연스럽게 다음 곡으로 전환 트리거
            this._onTrackEnd();
        } else if (remaining > this.crossfadeSeconds && this._isCrossfadingOut && !this._crossfadeInTimer) {
            // 사용자가 탐색 바를 앞으로 되감은 경우 볼륨 원복
            this._isCrossfadingOut = false;
            this.audio.volume = this.volume;
        }
    },

    _startCrossfadeIn() {
        const fadeMs = Math.min(this.crossfadeSeconds * 1000, 4000);
        const steps = 20;
        const interval = fadeMs / steps;
        let step = 0;

        if (this._crossfadeInTimer) clearInterval(this._crossfadeInTimer);
        this._crossfadeInTimer = setInterval(() => {
            step++;
            const progress = step / steps;
            const eased = 1 - Math.pow(1 - progress, 2);
            this.audio.volume = this.volume * eased;

            if (step >= steps) {
                clearInterval(this._crossfadeInTimer);
                this._crossfadeInTimer = null;
                this.audio.volume = this.volume;
            }
        }, interval);
    }
};
