// static/app.js

const socket = io();
let nickname = "";
let currentReplyId = null;
let mediaRecorder;
let audioChunks = [];

let localStream;
let peerConnections = {};
let currentCallID = null;

const STUN_SERVERS = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };

// --- Cache HTML elementů ---
const el = {
    loginDiv: document.getElementById('login'),
    mainAppDiv: document.getElementById('main-app'),
    sidebar: document.getElementById('sidebar'),
    userListDiv: document.getElementById('user-list'),
    messagesDiv: document.getElementById('messages'),
    replyContext: document.getElementById('reply-context'),
    msgInput: document.getElementById('msg'),
    imgInput: document.getElementById('img-input'),
    recordBtn: document.getElementById('record-btn'),
    nicknameInput: document.getElementById('nickname'),
    incomingCallModal: document.getElementById('incoming-call-modal'),
    incomingCallText: document.getElementById('incoming-call-text'),
    callModal: document.getElementById('call-modal'),
    localVideo: document.getElementById('local-video'),
    videosContainer: document.getElementById('videos-container'),
    toggleMicBtn: document.getElementById('toggle-mic-btn'),
    toggleCamBtn: document.getElementById('toggle-cam-btn'),
    groupCallBtn: document.getElementById('group-call-btn'),
    darkModeToggle: document.getElementById('dark-mode-toggle'),
};


// =================================================================================
// --- UI FUNKCE (SIDEBAR, DARK MODE, MENU ZPRÁV) ---
// =================================================================================

function toggleSidebar() {
    el.sidebar.classList.toggle('-translate-x-full');
}

// Schová menu u zprávy, pokud se klikne jinam
document.addEventListener('click', function(event) {
    document.querySelectorAll('.message-actions-menu').forEach(menu => {
        const toggleButton = menu.previousElementSibling;
        if (!menu.contains(event.target) && !toggleButton.contains(event.target)) {
            menu.classList.add('hidden');
        }
    });
});

function toggleMessageActions(messageId) {
    const menu = document.getElementById(`actions-menu-${messageId}`);
    if (menu) {
        // Schováme všechna ostatní menu
        document.querySelectorAll('.message-actions-menu').forEach(m => {
            if (m.id !== menu.id) m.classList.add('hidden');
        });
        menu.classList.toggle('hidden');
    }
}

// Dark Mode
if (localStorage.getItem('theme') === 'dark' || (!('theme' in localStorage) && window.matchMedia('(prefers-color-scheme: dark)').matches)) {
    document.documentElement.classList.add('dark');
    el.darkModeToggle.checked = true;
} else {
    document.documentElement.classList.remove('dark');
    el.darkModeToggle.checked = false;
}
el.darkModeToggle.addEventListener('change', () => {
    if (el.darkModeToggle.checked) {
        document.documentElement.classList.add('dark');
        localStorage.setItem('theme', 'dark');
    } else {
        document.documentElement.classList.remove('dark');
        localStorage.setItem('theme', 'light');
    }
});


// =================================================================================
// --- ZÁKLADNÍ A CHATOVACÍ FUNKCE ---
// =================================================================================

el.nicknameInput.addEventListener('keypress', e => { if (e.key === 'Enter') joinChat(); });
el.msgInput.addEventListener('keypress', e => { if (e.key === 'Enter') sendMsg(); });
el.recordBtn.addEventListener('mousedown', startRecording);
el.recordBtn.addEventListener('mouseup', stopRecording);
el.recordBtn.addEventListener('touchstart', e => { e.preventDefault(); startRecording(); });
el.recordBtn.addEventListener('touchend', e => { e.preventDefault(); stopRecording(); });
el.imgInput.addEventListener('change', handleImageUpload);

function joinChat() {
    nickname = el.nicknameInput.value.trim();
    if (!nickname) return;
    el.loginDiv.style.display = 'none';
    // Na mobilu se hlavní obsah zobrazí jako flex, na desktopu jako grid
    el.mainAppDiv.classList.remove('hidden');
    el.mainAppDiv.classList.add('flex');
    socket.emit('join', nickname);
}

function sendMsg() {
    const text = el.msgInput.value.trim();
    if (!text) return;
    socket.emit('message', {
        user: nickname,
        data: { type: 'text', content: text },
        reply_to_id: currentReplyId
    });
    el.msgInput.value = '';
    clearReplyContext();
}

function triggerUpload() { el.imgInput.click(); }

function handleImageUpload(event) {
    const file = event.target.files[0];
    if (!file) return;
    if (file.size > 12 * 1024 * 1024) return alert("File is too large (max 12MB).");
    
    const formData = new FormData();
    formData.append('file', file);
    formData.append('user', nickname);
    formData.append('type', 'image');
    if (currentReplyId) formData.append('reply_to_id', currentReplyId);

    fetch('/upload', { method: 'POST', body: formData })
        .then(response => response.json())
        .then(data => {
            if (!data.success) alert('Image upload failed.');
            clearReplyContext();
        })
        .catch(error => {
            console.error('Error while uploading image:', error);
            alert('Image upload failed.');
        });
    event.target.value = null;
}

async function startRecording() {
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        mediaRecorder = new MediaRecorder(stream);
        mediaRecorder.start();
        el.recordBtn.classList.add('recording');
        el.recordBtn.querySelector('ion-icon').setAttribute('name', 'stop-circle-outline');
        audioChunks = [];
        mediaRecorder.addEventListener("dataavailable", event => audioChunks.push(event.data));
    } catch (err) { alert("For recording voice messages it is neccesarry to grant access to microphone."); }
}

function stopRecording() {
    if (mediaRecorder && mediaRecorder.state === "recording") {
        mediaRecorder.stop();
        el.recordBtn.classList.remove('recording');
        el.recordBtn.querySelector('ion-icon').setAttribute('name', 'mic-outline');
        mediaRecorder.addEventListener("stop", () => {
            const audioBlob = new Blob(audioChunks, { type: 'audio/webm' });
            const formData = new FormData();
            formData.append('file', audioBlob, 'voice.webm');
            formData.append('user', nickname);
            formData.append('type', 'voice');
            if (currentReplyId) formData.append('reply_to_id', currentReplyId);

            fetch('/upload', { method: 'POST', body: formData })
                .then(response => response.json())
                .then(data => {
                    if (!data.success) alert('Recording voice message failed.');
                    clearReplyContext();
                })
                .catch(error => {
                    console.error('Error while recording voice message:', error);
                    alert('Recording voice message failed.');
                });
        });
    }
}

function replyTo(messageId) {
    const msgEl = document.querySelector(`[data-id='${messageId}']`);
    if (!msgEl) return;
    const author = msgEl.querySelector('.msg-author').innerText;
    const content = (msgEl.querySelector('.msg-content').innerText || "[Media]").substring(0, 50) + '...';
    el.replyContext.innerHTML = `You're answering to <strong>${author}</strong>: <em>${content}</em> <button onclick="clearReplyContext()" class="ml-2 text-red-500 font-bold">X</button>`;
    el.replyContext.classList.remove('hidden');
    currentReplyId = messageId;
    el.msgInput.focus();
}

function clearReplyContext() {
    el.replyContext.classList.add('hidden');
    currentReplyId = null;
}

function deleteMessage(messageId) {
    if (confirm("Opravdu smazat tuto zprávu?")) {
        socket.emit('delete_message', { id: messageId });
    }
}

socket.on('history', msgs => { el.messagesDiv.innerHTML = ''; msgs.forEach(displayMessage); });
socket.on('message', msg => displayMessage(msg));
socket.on('message_deleted', data => { document.querySelector(`[data-id='${data.id}']`)?.remove(); });

function displayMessage(msg) {
    const div = document.createElement('div');
    div.setAttribute('data-id', msg.id);
    div.className = 'mb-2 break-words message-container relative';

    const time = new Date(msg.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    let contentHtml = '';
    switch (msg.data.type) {
        case 'text': contentHtml = `<span>${msg.data.content.replace(/</g, "&lt;").replace(/>/g, "&gt;")}</span>`; break;
        case 'image': contentHtml = `<a href="${msg.data.url}" target="_blank"><img src="${msg.data.url}" alt="Picture" class="max-w-xs sm:max-w-sm rounded-md my-2 shadow-sm border" loading="lazy"></a>`; break;
        case 'voice': contentHtml = `<audio controls src="${msg.data.url}" class="my-2"></audio>`; break;
    }

    let replyHtml = '';
    if (msg.reply_context) {
        const replyContent = msg.reply_context.content.replace(/</g, "&lt;").replace(/>/g, "&gt;");
        replyHtml = `<div class="reply-quote border-l-2 border-gray-300 pl-2 mb-1 text-xs text-gray-500"><strong>${msg.reply_context.user}</strong>: ${replyContent}</div>`;
    }

    let actionsHtml = '';
    if (msg.user !== '🟢 System' && msg.user !== '🔴 System') {
        actionsHtml = `
            <div class="absolute top-0 right-0">
                <button onclick="toggleMessageActions('${msg.id}')" class="message-actions-toggle p-1 rounded-full hover:bg-gray-200 dark:hover:bg-gray-700">
                    <ion-icon name="ellipsis-vertical-outline"></ion-icon>
                </button>
                <div id="actions-menu-${msg.id}" class="message-actions-menu hidden absolute right-0 mt-2 w-40 bg-white dark:bg-gray-800 rounded-md shadow-lg z-10 text-sm border border-gray-200 dark:border-gray-700">
                    <a href="#" onclick="replyTo('${msg.id}'); toggleMessageActions('${msg.id}'); return false;" class="block px-4 py-2 hover:bg-gray-100 dark:hover:bg-gray-700">Reply</a>
                    ${msg.user === nickname ? `<a href="#" onclick="deleteMessage('${msg.id}'); return false;" class="block px-4 py-2 text-red-600 hover:bg-gray-100 dark:hover:bg-gray-700">Delete</a>` : ''}
                </div>
            </div>`;
    }

    const userClass = msg.user === '🟢 System' ? 'text-green-600' : (msg.user === '🔴 System' ? 'text-red-600' : 'text-blue-700');
    div.innerHTML = `
        <div class="flex items-center"><strong class="font-semibold ${userClass} msg-author">${msg.user}</strong><span class="text-xs text-gray-500 ml-2">[${time}]</span></div>
        ${replyHtml}
        <div class="mt-1 msg-content">${contentHtml}</div>
        ${actionsHtml}`;
    el.messagesDiv.appendChild(div);
    el.messagesDiv.scrollTop = el.messagesDiv.scrollHeight;
}


// =================================================================================
// --- WEBRTC a HOVORY ---
// =================================================================================

socket.on('update_user_list', (users) => {
    el.userListDiv.innerHTML = '';
    const otherUsers = Object.entries(users).filter(([sid]) => sid !== socket.id);
    let availableUsersCount = 0;
    otherUsers.forEach(([sid, user]) => {
        const userDiv = document.createElement('div');
        userDiv.className = 'flex items-center justify-between p-2 hover:bg-gray-100 dark:hover:bg-gray-600 rounded';
        const isAvailable = user.status === 'available';
        if (isAvailable) availableUsersCount++;
        const statusClass = isAvailable ? 'status-available' : 'status-in-call';
        userDiv.innerHTML = `
            <div><span class="status-dot ${statusClass} mr-2"></span><span>${user.nickname}</span></div>
            <button onclick="startCall('${sid}')" class="bg-green-500 text-white text-xs px-2 py-1 rounded" ${!isAvailable ? 'disabled' : ''}>📞</button>`;
        el.userListDiv.appendChild(userDiv);
    });
    el.groupCallBtn.disabled = availableUsersCount === 0;
});

async function initializeMedia() {
    if (localStream) localStream.getTracks().forEach(track => track.stop());
    let hasVideo = false, hasAudio = false;
    let videoStream = null, audioStream = null;
    let errorMessages = [];
    try {
        videoStream = await navigator.mediaDevices.getUserMedia({ video: true });
        hasVideo = true;
    } catch (err) { errorMessages.push("camera is not available"); }
    try {
        audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        hasAudio = true;
    } catch (err) { errorMessages.push("microphone is not available"); }

    if (!hasVideo && !hasAudio) { alert("Error: Can't get access to camera and microphone."); return false; }
    if (errorMessages.length > 0) alert(`Attention: ${errorMessages.join(' a ')}.`);

    localStream = new MediaStream();
    if (hasVideo) videoStream.getVideoTracks().forEach(track => localStream.addTrack(track));
    if (hasAudio) audioStream.getAudioTracks().forEach(track => localStream.addTrack(track));

    el.toggleCamBtn.disabled = !hasVideo;
    el.toggleMicBtn.disabled = !hasAudio;
    updateVisualsForMediaState(hasVideo, hasAudio);
    return true;
}

function updateVisualsForMediaState(videoEnabled, audioEnabled) {
    const localVideoContainer = el.localVideo.closest('.video-container');
    updateVideoContainer(localVideoContainer, localStream, `${nickname} (Me)`, true);
    
    el.toggleCamBtn.dataset.enabled = videoEnabled;
    el.toggleCamBtn.innerHTML = videoEnabled ? '<ion-icon name="videocam-outline" class="text-2xl"></ion-icon>' : '<ion-icon name="videocam-off-outline" class="text-2xl"></ion-icon>';
    
    el.toggleMicBtn.dataset.enabled = audioEnabled;
    el.toggleMicBtn.innerHTML = audioEnabled ? '<ion-icon name="mic-outline" class="text-2xl"></ion-icon>' : '<ion-icon name="mic-off-outline" class="text-2xl"></ion-icon>';
}


async function startCall(targetSid) { if (!await initializeMedia()) return; socket.emit('call_user', { target_sids: [targetSid] }); showCallUI(); }
async function startGroupCall() { const availableSids = Array.from(el.userListDiv.querySelectorAll('button:not([disabled])')).map(btn => btn.getAttribute('onclick').match(/'(.*?)'/)[1]); if (availableSids.length === 0) return alert("Noone is available."); if (!await initializeMedia()) return; socket.emit('call_user', { target_sids: availableSids }); showCallUI(); }
socket.on('incoming_call', (data) => { if (currentCallID) return; incomingCallInfo = data; currentCallID = data.call_id; el.incomingCallText.innerText = `Incoming ${data.is_group_call ? 'group ' : ''}call from ${data.from_nickname}`; el.incomingCallModal.classList.remove('hidden'); });
async function answerCall() { if (!await initializeMedia()) return; el.incomingCallModal.classList.add('hidden'); socket.emit('answer_call', { call_id: currentCallID }); showCallUI(); }
function rejectCall() { socket.emit('reject_call', { caller_sid: incomingCallInfo.from_sid }); el.incomingCallModal.classList.add('hidden'); currentCallID = null; }

socket.on('call_answered', (data) => { console.log("Call accepted. Connecting to:", data.existing_participants); for (const sid in data.existing_participants) { createPeerConnection(sid, true, data.existing_participants[sid].nickname); } });
socket.on('user_joined_call', (data) => { console.log(`New user ${data.new_peer_nickname} joined.`); createPeerConnection(data.new_peer_sid, false, data.new_peer_nickname); });
socket.on('call_rejected', (data) => { alert(`${data.from_nickname} hang up.`); handlePeerDisconnect(data.from_sid); });
socket.on('peer_hung_up', (data) => handlePeerDisconnect(data.sid));

function hangUp() { socket.emit('hang_up', { call_id: currentCallID }); closeAllConnections(); }
function closeAllConnections() { for (const sid in peerConnections) { if (peerConnections[sid]) peerConnections[sid].close(); } peerConnections = {}; if (localStream) { localStream.getTracks().forEach(track => track.stop()); localStream = null; } hideCallUI(); currentCallID = null; }
function handlePeerDisconnect(sid) { if (peerConnections[sid]) { peerConnections[sid].close(); delete peerConnections[sid]; } document.getElementById(`video-container-${sid}`)?.remove(); if (Object.keys(peerConnections).length === 0 && currentCallID) { closeAllConnections(); } }

function createAvatar(name, container) { const initials = name.substring(0, 2).toUpperCase(); const avatarDiv = container.querySelector('.video-avatar'); const initialsSpan = container.querySelector('.video-avatar-initials'); if (initialsSpan) initialsSpan.textContent = initials; if (avatarDiv) avatarDiv.classList.remove('hidden'); }
function updateVideoContainer(container, stream, name) { if(!container) return; const videoEl = container.querySelector('video'); const nameOverlay = container.querySelector('.video-overlay'); const hasVideoTrack = stream && stream.getVideoTracks().length > 0 && stream.getVideoTracks()[0].enabled; if (nameOverlay) nameOverlay.textContent = name; if (hasVideoTrack) { if(videoEl) { videoEl.srcObject = stream; videoEl.style.display = 'block'; } container.querySelector('.video-avatar')?.classList.add('hidden'); } else { if(videoEl) videoEl.style.display = 'none'; createAvatar(name, container); } }

function createPeerConnection(targetSid, isInitiator, targetNickname) { if (peerConnections[targetSid] || targetSid === socket.id) return; console.log(`Creating peer conection with ${targetNickname} (${targetSid}). Iniciator: ${isInitiator}`); const pc = new RTCPeerConnection(STUN_SERVERS); peerConnections[targetSid] = pc; if (localStream) localStream.getTracks().forEach(track => pc.addTrack(track, localStream)); pc.ontrack = (event) => { console.log("Accepted stream from", targetNickname); let videoContainer = document.getElementById(`video-container-${targetSid}`); if (!videoContainer) { videoContainer = document.createElement('div'); videoContainer.id = `video-container-${targetSid}`; videoContainer.className = 'video-container bg-gray-800 rounded-lg'; videoContainer.innerHTML = `<video autoplay playsinline></video><div class="video-overlay"></div><div class="video-avatar hidden"><span class="video-avatar-initials"></span></div>`; el.videosContainer.appendChild(videoContainer); } updateVideoContainer(videoContainer, event.streams[0], targetNickname); }; pc.onicecandidate = (event) => { if (event.candidate) socket.emit('webrtc_ice_candidate', { target_sid: targetSid, candidate: event.candidate }); }; pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected' || pc.connectionState === 'closed') handlePeerDisconnect(targetSid); }; if (isInitiator) { pc.createOffer().then(offer => pc.setLocalDescription(offer)).then(() => { socket.emit('webrtc_offer', { target_sid: targetSid, offer: pc.localDescription }); }); } }

socket.on('webrtc_offer', (data) => { console.log("Accepted webrtc_offer from", data.from_sid); createPeerConnection(data.from_sid, false, data.from_nickname); peerConnections[data.from_sid].setRemoteDescription(new RTCSessionDescription(data.offer)) .then(() => peerConnections[data.from_sid].createAnswer()) .then(answer => peerConnections[data.from_sid].setLocalDescription(answer)) .then(() => socket.emit('webrtc_answer', { target_sid: data.from_sid, answer: peerConnections[data.from_sid].localDescription })); });
socket.on('webrtc_answer', (data) => { console.log("Accepted webrtc_answer from", data.from_sid); if (peerConnections[data.from_sid]) peerConnections[data.from_sid].setRemoteDescription(new RTCSessionDescription(data.answer)); });
socket.on('webrtc_ice_candidate', (data) => { if (peerConnections[data.from_sid]) peerConnections[data.from_sid].addIceCandidate(new RTCIceCandidate(data.candidate)); });

function showCallUI() { el.callModal.classList.remove('hidden'); }
function hideCallUI() { el.callModal.classList.add('hidden'); el.videosContainer.innerHTML = `<div class="video-container bg-gray-800 rounded-lg"><video id="local-video" autoplay muted playsinline></video><div class="video-overlay" id="local-video-name"></div><div class="video-avatar hidden"><span class="video-avatar-initials"></span></div></div>`; el.localVideo = document.getElementById('local-video'); }

function toggleMic() { if (!localStream || localStream.getAudioTracks().length === 0) return; const audioTrack = localStream.getAudioTracks()[0]; const enabled = (audioTrack.enabled = !audioTrack.enabled); el.toggleMicBtn.dataset.enabled = enabled; el.toggleMicBtn.innerHTML = enabled ? '<ion-icon name="mic-outline" class="text-2xl"></ion-icon>' : '<ion-icon name="mic-off-outline" class="text-2xl"></ion-icon>'; }
function toggleCam() { if (!localStream || localStream.getVideoTracks().length === 0) return; const videoTrack = localStream.getVideoTracks()[0]; videoTrack.enabled = !videoTrack.enabled; updateVisualsForMediaState(videoTrack.enabled, el.toggleMicBtn.dataset.enabled === 'true'); }