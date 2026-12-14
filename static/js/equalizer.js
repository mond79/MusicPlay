/**
 * Mond Play — 이퀄라이저 (10-Band EQ)
 */

const Equalizer = {
    audioCtx: null,
    source: null,
    analyser: null,
    compressor: null,
    songGain: null,
    filters: [],
    isEnabled: false,
    isNormEnabled: false,
    userEnabled: false,
    userGains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    activeSongPreset: '',
    songVolumeAdj: 0,
    
    // 10 밴드 주파수
    frequencies: [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000],
    
    presets: {
        'Flat':           [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        'Acoustic':       [5, 5, 4, 1, 2, 2, 3, 4, 3, 2],
        'Bass Boost':     [6, 5, 4, 2, 1, 0, 0, 0, 0, 0],
        'Bass Booster':   [6, 5, 4, 2, 1, 0, 0, 0, 0, 0],
        'Bass Reducer':   [-6, -5, -4, -2, -1, 0, 0, 0, 0, 0],
        'Classical':      [5, 4, 3, 2, -2, -2, 0, 2, 4, 5],
        'Dance':          [7, 6, 3, 0, 0, -2, -4, -4, 0, 0],
        'Deep':           [5, 4, 2, 1, 3, 2, 1, -2, -4, -5],
        'Electronic':     [4, 3, 1, 0, -2, 2, 1, 2, 3, 4],
        'Hip-Hop':        [5, 4, 2, 3, -1, -2, 1, 2, -1, 1],
        'Jazz':           [4, 3, 1, 2, -2, -2, 0, 1, 3, 4],
        'Latin':          [4, 3, 0, 0, -2, -2, -2, 0, 3, 5],
        'Loudness':       [6, 4, 0, 0, -2, 0, -1, -5, 5, 1],
        'Lounge':         [-3, -2, -1, 1, 4, 2, 0, -1, 2, 1],
        'Piano':          [3, 2, 0, 3, 3, 2, 4, 5, 3, 4],
        'Pop':            [-2, -1, 2, 3, 4, 4, 2, 0, -1, -2],
        'R&B':            [3, 2, -1, 1, 3, 2, 1, 2, 1, 2],
        'Rock':           [5, 4, 3, 1, -1, -2, 1, 3, 4, 5],
        'Small Speakers': [6, 4, 4, 2, 1, 0, -1, -3, -4, -5],
        'Spoken Word':    [-4, -1, 0, 1, 4, 5, 5, 4, 2, 0],
        'Treble Booster': [0, 0, 0, 0, 0, 1, 2, 4, 5, 6],
        'Treble Reducer': [0, 0, 0, 0, 0, -1, -2, -4, -5, -6],
        'Vocal Booster':  [-2, -3, -3, 1, 4, 4, 3, 2, 0, -1]
    },

    init() {
        this._bindUI();

        // 저장된 EQ 상태 복원
        const saved = localStorage.getItem('mp-eq');
        if (saved) {
            try {
                const data = JSON.parse(saved);
                this.userEnabled = data.enabled || false;
                this.isEnabled = this.userEnabled;
                if (Array.isArray(data.gains) && data.gains.length === this.frequencies.length) {
                    this.userGains = data.gains.map(v => parseFloat(v) || 0);
                }
                
                // AudioContext는 사용자 상호작용 후 생성/초기화되므로 UI만 먼저 세팅
                document.getElementById('eq-toggle').checked = this.isEnabled;
                document.getElementById('eq-sliders').classList.toggle('disabled', !this.isEnabled);
                this._updateSlidersTo(this.userGains);
            } catch(e) {}
        }

        // 저장된 노멀라이제이션 상태 복원
        const savedNorm = localStorage.getItem('mp-norm');
        this.isNormEnabled = savedNorm === 'true';
    },

    // 실제 Web Audio API 초기화 (최초 재생 시 호출됨)
    _initAudioContext() {
        if (this.audioCtx) return;

        const audioEl = Player.audio;
        if (!audioEl) {
            console.warn('[EQ] Player.audio가 없습니다');
            return;
        }

        try {
            const AudioContext = window.AudioContext || window.webkitAudioContext;
            this.audioCtx = new AudioContext();
            console.log('[EQ] AudioContext 생성 완료, state:', this.audioCtx.state);

            // 10 밴드 필터 생성
            this.filters = this.frequencies.map(freq => {
                const filter = this.audioCtx.createBiquadFilter();
                filter.type = 'peaking';
                filter.frequency.value = freq;
                filter.Q.value = 1;
                filter.gain.value = 0;
                return filter;
            });

            // AnalyserNode 생성
            this.analyser = this.audioCtx.createAnalyser();
            this.analyser.fftSize = 256;

            // DynamicsCompressor (볼륨 노멀라이제이션)
            this.compressor = this.audioCtx.createDynamicsCompressor();
            this.compressor.threshold.value = -24;
            this.compressor.knee.value = 30;
            this.compressor.ratio.value = 12;
            this.compressor.attack.value = 0.003;
            this.compressor.release.value = 0.25;

            // 곡별 볼륨 보정용 GainNode (-100% ~ +100% -> 0.0 ~ 2.0)
            this.songGain = this.audioCtx.createGain();
            this._applySongGainValue();

            // 소스 연결 체인
            this.source = this.audioCtx.createMediaElementSource(audioEl);
            
            // 체인 연결: source → [filters] → [compressor] → songGain → analyser → destination
            this._rebuildChain();

            // 초기 게인 적용
            this._applyCurrentGains();

            console.log('[EQ] 오디오 체인 연결 완료, analyser:', !!this.analyser, ', compressor:', !!this.compressor);
        } catch (e) {
            console.error('[EQ] AudioContext 초기화 실패:', e);
            // 실패 시 상태 정리
            this.audioCtx = null;
            this.analyser = null;
            this.source = null;
            this.songGain = null;
        }
    },

    _bindUI() {
        const modal = document.getElementById('eq-modal');
        const btnOpen = document.getElementById('btn-eq');
        const btnClose = document.getElementById('eq-close');
        
        if (btnOpen) btnOpen.addEventListener('click', () => {
            modal.classList.remove('hidden');
        });
        
        if (btnClose) btnClose.addEventListener('click', () => {
            modal.classList.add('hidden');
        });

        // 배경 클릭 닫기
        modal.addEventListener('click', (e) => {
            if (e.target === modal) modal.classList.add('hidden');
        });

        // 켜기/끄기 토글 (수동 변경 시 사용자 기본값으로 저장)
        const toggle = document.getElementById('eq-toggle');
        toggle.addEventListener('change', (e) => {
            this.activeSongPreset = '';
            this.userEnabled = e.target.checked;
            this.isEnabled = this.userEnabled;
            this._saveState();
            
            if (!this.audioCtx) this._initAudioContext();
            this._rebuildChain();
            
            document.getElementById('eq-sliders').classList.toggle('disabled', !this.isEnabled);
        });

        // 슬라이더 변경 이벤트
        const sliders = document.querySelectorAll('.eq-slider');
        sliders.forEach((slider, idx) => {
            slider.addEventListener('input', (e) => {
                const val = parseFloat(e.target.value);
                this.activeSongPreset = '';
                this.userGains[idx] = val;
                if (this.filters[idx]) {
                    this.filters[idx].gain.value = val;
                }
                this._saveState();
            });
        });

        // 프리셋 선택
        const presetSelect = document.getElementById('eq-preset');
        
        // 프리셋 옵션 채우기
        for (let key in this.presets) {
            if (key === 'Bass Boost') continue; // 'Bass Booster'와 중복 방지
            const opt = document.createElement('option');
            opt.value = key;
            opt.textContent = key;
            presetSelect.appendChild(opt);
        }

        presetSelect.addEventListener('change', (e) => {
            const p = e.target.value;
            if (this.presets[p]) {
                this.activeSongPreset = '';
                this.userGains = [...this.presets[p]];
                this._updateSlidersTo(this.presets[p]);
                this._applyCurrentGains();
                this._saveState();
            }
        });
    },

    // 오디오 체인 재구성: source → [filters] → [compressor] → songGain → analyser → destination
    _rebuildChain() {
        if (!this.audioCtx || !this.source) return;
        
        // 기존 연결 해제
        this.source.disconnect();
        this.filters.forEach(f => f.disconnect());
        if (this.compressor) this.compressor.disconnect();
        if (this.songGain) this.songGain.disconnect();
        if (this.analyser) this.analyser.disconnect();
        
        let prevNode = this.source;
        
        // EQ 필터 체인 (켜져있거나 곡별 프리셋이 활성화되었을 때)
        if (this.isEnabled || this.activeSongPreset) {
            this.filters.forEach(filter => {
                prevNode.connect(filter);
                prevNode = filter;
            });
        }
        
        // 노멀라이제이션 (켜져있을 때만)
        if (this.isNormEnabled && this.compressor) {
            prevNode.connect(this.compressor);
            prevNode = this.compressor;
        }

        // 곡별 볼륨 조절 GainNode
        if (this.songGain) {
            prevNode.connect(this.songGain);
            prevNode = this.songGain;
        }
        
        // 항상 analyser → destination
        prevNode.connect(this.analyser);
        this.analyser.connect(this.audioCtx.destination);
    },

    // 곡별 볼륨 보정 (-100% ~ +100% -> 0.0 ~ 2.0 게인)
    setSongVolumeAdjustment(adjPercent) {
        const clamped = Math.max(-100, Math.min(100, parseInt(adjPercent) || 0));
        this.songVolumeAdj = clamped;
        this._applySongGainValue();
    },

    _applySongGainValue() {
        if (!this.songGain || !this.audioCtx) return;
        const gainVal = Math.max(0, 1 + this.songVolumeAdj / 100);
        try {
            this.songGain.gain.setTargetAtTime(gainVal, this.audioCtx.currentTime, 0.02);
        } catch (e) {
            this.songGain.gain.value = gainVal;
        }
    },

    // 곡별 지정 이퀄라이저 프리셋 임시 적용 (사용자 기본 EQ 설정 보존)
    applySongPreset(presetName) {
        const toggle = document.getElementById('eq-toggle');
        const slidersEl = document.getElementById('eq-sliders');
        const presetSelect = document.getElementById('eq-preset');

        if (presetName && this.presets[presetName]) {
            this.activeSongPreset = presetName;
            this.isEnabled = true;
            this._updateSlidersTo(this.presets[presetName]);
            this._applyCurrentGains();
            if (toggle) toggle.checked = true;
            if (slidersEl) slidersEl.classList.remove('disabled');
            if (presetSelect) presetSelect.value = presetName;
            if (this.audioCtx) this._rebuildChain();
        } else if (this.activeSongPreset) {
            // 이전 곡이 곡별 프리셋을 쓰고 있었다면 사용자 원래 EQ 상태로 복원
            this.activeSongPreset = '';
            this.isEnabled = this.userEnabled;
            this._updateSlidersTo(this.userGains);
            this._applyCurrentGains();
            if (toggle) toggle.checked = this.userEnabled;
            if (slidersEl) slidersEl.classList.toggle('disabled', !this.userEnabled);
            if (presetSelect) presetSelect.value = '';
            if (this.audioCtx) this._rebuildChain();
        }
    },

    toggleNormalization(enabled) {
        this.isNormEnabled = enabled;
        localStorage.setItem('mp-norm', enabled ? 'true' : 'false');
        if (this.audioCtx) {
            this._rebuildChain();
        }
    },

    _updateSlidersTo(gainsArray) {
        const sliders = document.querySelectorAll('.eq-slider');
        sliders.forEach((slider, idx) => {
            if (gainsArray[idx] !== undefined) {
                slider.value = gainsArray[idx];
            }
        });
    },

    _applyCurrentGains() {
        const sliders = document.querySelectorAll('.eq-slider');
        sliders.forEach((slider, idx) => {
            if (this.filters[idx]) {
                this.filters[idx].gain.value = parseFloat(slider.value);
            }
        });
    },

    _saveState() {
        const sliders = document.querySelectorAll('.eq-slider');
        const gains = Array.from(sliders).map(s => parseFloat(s.value));
        this.userGains = gains;
        localStorage.setItem('mp-eq', JSON.stringify({
            enabled: this.userEnabled,
            gains: gains
        }));
    },

    // Player의 play 이벤트 시 호출하여 중지된 AudioContext를 깨움
    resume() {
        if (!this.audioCtx) {
            this._initAudioContext();
        }
        if (this.audioCtx && this.audioCtx.state === 'suspended') {
            this.audioCtx.resume();
        }
    }
};
