/**
 * Mond Play — 노래 정보 다이얼로그 (6탭)
 * iTunes 스타일의 상세 노래 정보 편집/표시 모달
 */

const SongInfo = {
    currentSong: null,
    originalSongBackup: null,
    pendingCoverBase64: null,
    overlay: null,

    init() {
        this.overlay = document.getElementById('song-info-overlay');
        this._bindTabs();
        this._bindFooter();
        this._bindArtwork();
        this._bindLyrics();
        this._bindOptions();
        this._bindRating();
    },

    async open(songId) {
        const res = await fetch(`/api/songs/${songId}`);
        this.currentSong = await res.json();
        this.originalSongBackup = { ...this.currentSong };
        this.pendingCoverBase64 = null;

        const undoBar = document.getElementById('auto-tag-undo-bar');
        if (undoBar) undoBar.classList.add('hidden');

        this._populateFields();
        this.overlay.classList.remove('hidden');

        // 첫 번째 탭 활성화
        this._switchTab('details');
    },

    close() {
        this.overlay.classList.add('hidden');
        this.currentSong = null;
        this.originalSongBackup = null;
        this.pendingCoverBase64 = null;
        const undoBar = document.getElementById('auto-tag-undo-bar');
        if (undoBar) undoBar.classList.add('hidden');
    },

    // ─── 탭 ───

    _bindTabs() {
        document.querySelectorAll('.dialog-tab').forEach(tab => {
            tab.addEventListener('click', () => {
                this._switchTab(tab.dataset.tab);
            });
        });
    },

    _switchTab(tabName) {
        document.querySelectorAll('.dialog-tab').forEach(t => {
            t.classList.toggle('active', t.dataset.tab === tabName);
        });
        document.querySelectorAll('.dialog-tab-content').forEach(c => {
            c.classList.toggle('active', c.dataset.tab === tabName);
        });
    },

    // ─── 푸터 ───

    _bindFooter() {
        // 취소
        document.getElementById('dialog-cancel').addEventListener('click', () => this.close());

        // 오버레이 클릭으로 닫기
        this.overlay.addEventListener('click', (e) => {
            if (e.target === this.overlay) this.close();
        });

        // 확인 (저장)
        document.getElementById('dialog-save').addEventListener('click', () => this._save());

        // 이전/다음 네비게이션
        document.getElementById('dialog-prev').addEventListener('click', () => {
            // 현재 곡이 리스트에 있다면 이전 곡으로
            const songs = Library.songs;
            const idx = songs.findIndex(s => s.id === this.currentSong.id);
            if (idx > 0) {
                this._saveQuiet();
                this.open(songs[idx - 1].id);
            }
        });

        document.getElementById('dialog-next').addEventListener('click', () => {
            const songs = Library.songs;
            const idx = songs.findIndex(s => s.id === this.currentSong.id);
            if (idx < songs.length - 1) {
                this._saveQuiet();
                this.open(songs[idx + 1].id);
            }
        });

        // 재생 횟수 재설정
        document.getElementById('info-reset-plays').addEventListener('click', async () => {
            if (this.currentSong) {
                await fetch(`/api/songs/${this.currentSong.id}/reset-plays`, { method: 'POST' });
                document.getElementById('info-play-count').textContent = '0';
                document.getElementById('info-last-played').textContent = '';
                this.currentSong.play_count = 0;
                this.currentSong.last_played = '';
            }
        });

        // ESC로 닫기
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && !this.overlay.classList.contains('hidden')) {
                this.close();
            }
        });
    },

    // ─── 앨범 표지 ───

    _bindArtwork() {
        const addBtn = document.getElementById('btn-add-artwork');
        const fileInput = document.getElementById('artwork-file-input');

        addBtn.addEventListener('click', () => fileInput.click());

        fileInput.addEventListener('change', async (e) => {
            const file = e.target.files[0];
            if (!file || !this.currentSong) return;

            const formData = new FormData();
            formData.append('cover', file);

            const res = await fetch(`/api/songs/${this.currentSong.id}/cover`, {
                method: 'PUT',
                body: formData
            });
            const data = await res.json();

            if (data.success) {
                // 미리보기 업데이트
                const img = document.getElementById('info-artwork');
                img.src = `/api/songs/${this.currentSong.id}/cover?t=${Date.now()}`;
                img.classList.add('visible');
                document.getElementById('artwork-no-cover').style.display = 'none';

                // 헤더 커버도 업데이트
                const headerImg = document.getElementById('dialog-cover');
                headerImg.src = img.src;

                this.currentSong.dominant_color = data.dominant_color;
                App.showToast('앨범 표지가 업데이트되었습니다');
            }

            fileInput.value = '';
        });

        // ✨ iTunes API 기반 태그 & 고화질 커버 자동 매칭 (미리보기 방식)
        const autoBtns = [
            document.getElementById('btn-auto-tag'),
            document.getElementById('btn-auto-artwork')
        ].filter(Boolean);

        autoBtns.forEach(btn => {
            btn.addEventListener('click', () => this._autoMatchMetadata(autoBtns));
        });

        // ↩ 원래대로 되돌리기 버튼
        const undoBtn = document.getElementById('btn-undo-auto-tag');
        if (undoBtn) {
            undoBtn.addEventListener('click', () => this._restoreOriginalMetadata());
        }
    },

    _restoreOriginalMetadata() {
        if (!this.originalSongBackup || !this.currentSong) return;

        Object.assign(this.currentSong, this.originalSongBackup);
        this.pendingCoverBase64 = null;
        this._populateFields();

        const undoBar = document.getElementById('auto-tag-undo-bar');
        if (undoBar) undoBar.classList.add('hidden');

        App.showToast('↩ 변경 전 원래 곡 정보로 되돌렸습니다');
    },

    async _autoMatchMetadata(buttons) {
        if (!this.currentSong) return;

        const originalHtmls = buttons.map(b => b.innerHTML);
        buttons.forEach(b => {
            b.innerHTML = '⏳ 검색 중...';
            b.disabled = true;
        });

        try {
            const currentTitle = document.getElementById('info-title').value.trim() || this.currentSong.title;
            const currentArtist = document.getElementById('info-artist').value.trim() || this.currentSong.artist;

            const res = await fetch(`/api/songs/${this.currentSong.id}/auto-tag`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ title: currentTitle, artist: currentArtist })
            });
            const data = await res.json();

            if (res.ok && data.success) {
                const meta = data.meta;

                // 변경 전 원래 곡 정보 배너 표시
                const undoBar = document.getElementById('auto-tag-undo-bar');
                const origText = document.getElementById('auto-tag-orig-text');
                if (undoBar && origText && this.originalSongBackup) {
                    const origTitle = this.originalSongBackup.title || '제목 없음';
                    const origArtist = this.originalSongBackup.artist || '아티스트 없음';
                    origText.textContent = `${origTitle} — ${origArtist}`;
                    undoBar.classList.remove('hidden');
                }

                // 폼 입력칸에만 미리보기로 채우기 (DB/파일은 '확인' 버튼 누를 때 저장)
                Object.assign(this.currentSong, meta);
                this._populateFields();

                // 커버 이미지 미리보기 반영
                if (data.cover_data_url) {
                    this.pendingCoverBase64 = data.cover_data_url;
                    const artworkImg = document.getElementById('info-artwork');
                    const headerImg = document.getElementById('dialog-cover');
                    artworkImg.src = data.cover_data_url;
                    artworkImg.classList.add('visible');
                    document.getElementById('artwork-no-cover').style.display = 'none';
                    headerImg.src = data.cover_data_url;
                    headerImg.classList.add('visible');
                    document.querySelector('.dialog-no-cover').style.display = 'none';
                }

                App.showToast('✨ 미리보기가 적용되었습니다. [확인]을 눌러야 최종 저장됩니다!');
            } else {
                App.showToast(data.error || '일치하는 음원 정보를 찾지 못했습니다.');
            }
        } catch (err) {
            console.error('자동 태그 매칭 오류:', err);
            App.showToast('자동 매칭 중 오류가 발생했습니다.');
        } finally {
            buttons.forEach((b, i) => {
                b.innerHTML = originalHtmls[i];
                b.disabled = false;
            });
        }
    },

    // ─── 가사 자동 검색 ───

    _bindLyrics() {
        const btn = document.getElementById('btn-fetch-lyrics');
        if (!btn) return;

        btn.addEventListener('click', async () => {
            if (!this.currentSong) return;

            const originalText = btn.innerHTML;
            btn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="spin"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg> 검색 중...`;
            btn.disabled = true;

            try {
                const res = await fetch(`/api/songs/${this.currentSong.id}/fetch-lyrics`);
                const data = await res.json();

                if (data.success && data.lyrics) {
                    document.getElementById('info-lyrics').value = data.lyrics;
                    App.showToast('가사를 성공적으로 가져왔습니다!');
                } else {
                    App.showToast('가사를 찾을 수 없습니다.');
                }
            } catch (e) {
                console.error(e);
                App.showToast('가사 검색 중 오류가 발생했습니다.');
            } finally {
                btn.innerHTML = originalText;
                btn.disabled = false;
            }
        });
    },

    // ─── 옵션 체크박스 ───

    _bindOptions() {
        document.getElementById('info-start-check').addEventListener('change', (e) => {
            document.getElementById('info-start-time').disabled = !e.target.checked;
        });
        document.getElementById('info-stop-check').addEventListener('change', (e) => {
            document.getElementById('info-stop-time').disabled = !e.target.checked;
        });

        const volSlider = document.getElementById('info-volume-adj');
        const volVal = document.getElementById('info-volume-adj-val');
        if (volSlider && volVal) {
            volSlider.addEventListener('input', () => {
                const v = parseInt(volSlider.value) || 0;
                volVal.textContent = `${v > 0 ? '+' : ''}${v}%`;
            });
        }
    },

    // ─── 별점 ───

    _bindRating() {
        // 초기 렌더링은 _populateFields에서 수행
    },

    _renderRating(rating) {
        const container = document.getElementById('info-rating');
        container.innerHTML = '';

        for (let i = 1; i <= 5; i++) {
            const star = document.createElement('span');
            star.className = `rating-star ${i <= rating ? 'filled' : ''}`;
            star.textContent = i <= rating ? '★' : '☆';
            star.addEventListener('click', () => {
                // 같은 별점을 다시 클릭하면 0으로
                const newRating = (i === this.currentSong.rating) ? 0 : i;
                this.currentSong.rating = newRating;
                this._renderRating(newRating);
            });
            container.appendChild(star);
        }

        // 좋아요 하트
        const heart = document.createElement('span');
        heart.className = `rating-heart ${this.currentSong.liked ? 'liked' : ''}`;
        heart.innerHTML = this.currentSong.liked ? '♥' : '♡';
        heart.addEventListener('click', async () => {
            const res = await fetch(`/api/songs/${this.currentSong.id}/like`, { method: 'POST' });
            const data = await res.json();
            this.currentSong.liked = data.liked;
            heart.className = `rating-heart ${data.liked ? 'liked' : ''}`;
            heart.innerHTML = data.liked ? '♥' : '♡';
            Library.updateSongLike(this.currentSong.id, data.liked);
        });
        container.appendChild(heart);
    },

    // ─── 필드 채우기 ───

    _populateFields() {
        const s = this.currentSong;
        if (!s) return;

        // 헤더
        document.getElementById('dialog-title').textContent = s.title || '알 수 없는 곡';
        document.getElementById('dialog-artist').textContent = s.artist || '';
        document.getElementById('dialog-album').textContent = s.album || '';

        const headerImg = document.getElementById('dialog-cover');
        const headerNoCover = document.querySelector('.dialog-no-cover');
        const coverVer = this._coverTimestamp || '';
        headerImg.src = `/api/songs/${s.id}/cover${coverVer ? '?t=' + coverVer : ''}`;
        headerImg.onload = () => { headerImg.classList.add('visible'); headerNoCover.style.display = 'none'; };
        headerImg.onerror = () => { headerImg.classList.remove('visible'); headerNoCover.style.display = 'flex'; };

        // 탭 1: 세부사항
        document.getElementById('info-title').value = s.title || '';
        document.getElementById('info-artist').value = s.artist || '';
        document.getElementById('info-album').value = s.album || '';
        document.getElementById('info-album-artist').value = s.album_artist || '';
        document.getElementById('info-composer').value = s.composer || '';
        document.getElementById('info-lyricist').value = s.lyricist || '';
        document.getElementById('info-grouping').value = s.grouping || '';
        document.getElementById('info-year').value = s.year || '';
        document.getElementById('info-track-num').value = s.track_number || '';
        document.getElementById('info-track-total').value = s.track_total || '';
        document.getElementById('info-disc-num').value = s.disc_number || '';
        document.getElementById('info-disc-total').value = s.disc_total || '';
        document.getElementById('info-compilation').checked = !!s.compilation;
        document.getElementById('info-bpm').value = s.bpm || '';
        document.getElementById('info-comment').value = s.comment || '';

        // 장르 드롭다운
        const genreSelect = document.getElementById('info-genre');
        genreSelect.value = s.genre || '';
        if (!genreSelect.value && s.genre) {
            // 목록에 없는 장르면 옵션 추가
            const opt = document.createElement('option');
            opt.value = s.genre;
            opt.textContent = s.genre;
            genreSelect.appendChild(opt);
            genreSelect.value = s.genre;
        }

        // 재생 횟수
        document.getElementById('info-play-count').textContent = s.play_count || '0';
        if (s.last_played) {
            const d = new Date(s.last_played);
            document.getElementById('info-last-played').textContent =
                `(최근 재생 날짜: ${d.toLocaleDateString('ko-KR')} ${d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })})`;
        } else {
            document.getElementById('info-last-played').textContent = '';
        }

        // 별점
        this._renderRating(s.rating || 0);

        // 탭 2: 앨범 표지
        const artworkImg = document.getElementById('info-artwork');
        const artworkNoCover = document.getElementById('artwork-no-cover');
        artworkImg.src = `/api/songs/${s.id}/cover${coverVer ? '?t=' + coverVer : ''}`;
        artworkImg.onload = () => { artworkImg.classList.add('visible'); artworkNoCover.style.display = 'none'; };
        artworkImg.onerror = () => { artworkImg.classList.remove('visible'); artworkNoCover.style.display = 'flex'; };

        // 탭 3: 가사
        document.getElementById('info-lyrics').value = s.lyrics || '';

        // 탭 4: 옵션
        document.getElementById('info-media-kind').value = s.media_kind || '음악';
        document.getElementById('info-start-time').value = s.start_time ?
            Player._formatTime(s.start_time) : '0:00';
        document.getElementById('info-stop-time').value = s.stop_time ?
            Player._formatTime(s.stop_time) : Player._formatTime(s.duration);
        document.getElementById('info-start-check').checked = !!s.start_time;
        document.getElementById('info-stop-check').checked = !!s.stop_time;
        document.getElementById('info-start-time').disabled = !s.start_time;
        document.getElementById('info-stop-time').disabled = !s.stop_time;
        document.getElementById('info-remember-pos').checked = !!s.remember_position;
        document.getElementById('info-skip-shuffle').checked = !!s.skip_when_shuffling;
        const volAdj = parseInt(s.volume_adjustment) || 0;
        document.getElementById('info-volume-adj').value = volAdj;
        const volValEl = document.getElementById('info-volume-adj-val');
        if (volValEl) volValEl.textContent = `${volAdj > 0 ? '+' : ''}${volAdj}%`;
        document.getElementById('info-equalizer').value = s.equalizer || '';

        // 탭 5: 정렬
        document.getElementById('info-sort-title').value = s.sort_title || '';
        document.getElementById('info-sort-artist').value = s.sort_artist || '';
        document.getElementById('info-sort-album').value = s.sort_album || '';
        document.getElementById('info-sort-album-artist').value = s.sort_album_artist || '';

        // 탭 6: 파일
        document.getElementById('info-file-path').textContent = s.file_path || '';
        document.getElementById('info-file-size').textContent = this._formatFileSize(s.file_size);
        document.getElementById('info-file-format').textContent = s.file_format || '';
        document.getElementById('info-file-bitrate').textContent = s.bitrate ?
            `${Math.round(s.bitrate / 1000)} kbps` : '';
        document.getElementById('info-file-samplerate').textContent = s.sample_rate ?
            `${s.sample_rate} Hz` : '';
        document.getElementById('info-file-channels').textContent = s.channels === 2 ?
            '스테레오' : s.channels === 1 ? '모노' : `${s.channels}ch`;
        document.getElementById('info-file-duration').textContent = Player._formatTime(s.duration);
    },

    // ─── 저장 ───

    async _save() {
        if (!this.currentSong) return;

        const savedSongId = this.currentSong.id;
        const hadCoverUpdate = !!this.pendingCoverBase64;
        const data = this._collectFormData();

        try {
            const res = await fetch(`/api/songs/${savedSongId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });
            const result = await res.json();

            const ts = Date.now();
            this._coverTimestamp = ts;

            App.showToast('노래 정보가 저장되었습니다');

            // 라이브러리 새로고침
            await Promise.all([Library.loadSongs(), Library.loadAlbums(), Library.loadArtists()]);
            App.refreshCurrentView();

            if (hadCoverUpdate) {
                document.querySelectorAll(`.song-item[data-song-id="${savedSongId}"] img.song-mini-cover`).forEach(img => {
                    img.src = `/api/songs/${savedSongId}/cover?t=${ts}`;
                });
            }

            // 재생 대기열 내 같은 곡 정보도 즉시 동기화
            if (result.song && window.Player && Array.isArray(Player.queue)) {
                Player.queue.forEach(qSong => {
                    if (qSong.id === savedSongId) Object.assign(qSong, result.song);
                });
            }

            if (Player.currentSong() && Player.currentSong().id === savedSongId && result.song) {
                Object.assign(Player.currentSong(), result.song);
                Player._updateNowPlaying(Player.currentSong());
                Player.applySongOptions(Player.currentSong());
                if (hadCoverUpdate) {
                    const playerCover = document.getElementById('player-cover');
                    if (playerCover) playerCover.src = `/api/songs/${savedSongId}/cover?t=${ts}`;
                }
            }

            this.close();
        } catch (e) {
            console.error('저장 오류:', e);
            App.showToast('저장 중 오류가 발생했습니다');
        }
    },

    async _saveQuiet() {
        if (!this.currentSong) return;
        const data = this._collectFormData();
        try {
            await fetch(`/api/songs/${this.currentSong.id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });
        } catch (e) {
            console.error('자동 저장 오류:', e);
        }
    },

    _collectFormData() {
        const startChecked = document.getElementById('info-start-check').checked;
        const stopChecked = document.getElementById('info-stop-check').checked;
        const parsedStart = startChecked ? this._parseTime(document.getElementById('info-start-time').value) : 0;
        let parsedStop = stopChecked ? this._parseTime(document.getElementById('info-stop-time').value) : 0;
        if (parsedStop > 0 && parsedStop <= parsedStart) {
            parsedStop = 0;
        }

        return {
            title: document.getElementById('info-title').value,
            artist: document.getElementById('info-artist').value,
            album: document.getElementById('info-album').value,
            album_artist: document.getElementById('info-album-artist').value,
            composer: document.getElementById('info-composer').value,
            lyricist: document.getElementById('info-lyricist').value,
            grouping: document.getElementById('info-grouping').value,
            genre: document.getElementById('info-genre').value,
            year: parseInt(document.getElementById('info-year').value) || 0,
            track_number: parseInt(document.getElementById('info-track-num').value) || 0,
            track_total: parseInt(document.getElementById('info-track-total').value) || 0,
            disc_number: parseInt(document.getElementById('info-disc-num').value) || 1,
            disc_total: parseInt(document.getElementById('info-disc-total').value) || 1,
            compilation: document.getElementById('info-compilation').checked ? 1 : 0,
            bpm: parseInt(document.getElementById('info-bpm').value) || 0,
            rating: this.currentSong.rating || 0,
            comment: document.getElementById('info-comment').value,
            lyrics: document.getElementById('info-lyrics').value,
            media_kind: document.getElementById('info-media-kind').value,
            start_time: parsedStart,
            stop_time: parsedStop,
            remember_position: document.getElementById('info-remember-pos').checked ? 1 : 0,
            skip_when_shuffling: document.getElementById('info-skip-shuffle').checked ? 1 : 0,
            volume_adjustment: parseInt(document.getElementById('info-volume-adj').value) || 0,
            equalizer: document.getElementById('info-equalizer').value,
            sort_title: document.getElementById('info-sort-title').value,
            sort_artist: document.getElementById('info-sort-artist').value,
            sort_album: document.getElementById('info-sort-album').value,
            sort_album_artist: document.getElementById('info-sort-album-artist').value,
            ...(this.pendingCoverBase64 ? { cover_base64: this.pendingCoverBase64 } : {})
        };
    },

    // ─── 유틸리티 ───

    _parseTime(str) {
        if (!str) return 0;
        const trimmed = String(str).trim();
        if (!trimmed) return 0;
        const parts = trimmed.split(':').map(p => parseFloat(p));
        if (parts.some(n => isNaN(n) || n < 0)) return 0;
        if (parts.length === 1) return parts[0];
        if (parts.length === 2) return parts[0] * 60 + parts[1];
        if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
        return 0;
    },

    _formatFileSize(bytes) {
        if (!bytes) return '';
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }
};
