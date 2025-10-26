import os
import base64
import uuid
from datetime import datetime
from flask import Flask, render_template, send_from_directory, request, jsonify
from flask_socketio import SocketIO, emit, join_room, leave_room
from werkzeug.utils import secure_filename
import threading
import logging

# Vypnutí nadbytečného logování z Werkzeug
log = logging.getLogger('werkzeug')
log.setLevel(logging.ERROR)

# --- Konfigurace ---
UPLOAD_FOLDER = 'uploads'
if not os.path.exists(UPLOAD_FOLDER):
    os.makedirs(UPLOAD_FOLDER)

try:
    with open('index.html', 'r', encoding='utf-8') as f:
        html_template = f.read()
except FileNotFoundError:
    html_template = "<h1>Chyba: Soubor index.html nebyl nalezen.</h1>"

app = Flask(__name__)
app.config['SECRET_KEY'] = 'letadlo123'
socketio = SocketIO(app, async_mode='eventlet')

# --- Správa stavu ---
users = {}      # {sid: {'nickname': str, 'status': str, 'current_call': str | None}}
messages = []
calls = {}      # {call_id: {'participants': set}}
lock = threading.Lock()

# --- Helper funkce (beze změny) ---
def find_message(message_id):
    for msg in messages:
        if msg.get('id') == message_id: return msg
    return None

def save_uploaded_file(base64_data, user, original_filename):
    try:
        header, encoded = base64_data.split(",", 1)
        file_data = base64.b64decode(encoded)
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        safe_filename = secure_filename(original_filename)
        filename = f"{timestamp}_{user}_{safe_filename}"
        filepath = os.path.join(UPLOAD_FOLDER, filename)
        with open(filepath, "wb") as f: f.write(file_data)
        return f"/uploads/{filename}"
    except Exception as e:
        print(f"Error while saving file: {e}")
        return None

def create_and_broadcast_message(user, data, reply_to_id=None):
    now = datetime.now()
    msg = {'id': str(uuid.uuid4()), 'time': now.isoformat(), 'user': user, 'data': data, 'reply_context': None}
    
    if reply_to_id and (original_msg := find_message(reply_to_id)):
        content_snippet = ""
        msg_type = original_msg['data'].get('type')

        if msg_type == 'text':
            content_snippet = original_msg['data'].get('content', '')
            # Zkrátíme textový úryvek
            if len(content_snippet) > 50:
                content_snippet = content_snippet[:50] + '...'
        elif msg_type == 'image':
            content_snippet = "[Obrázek]"
        elif msg_type == 'voice':
            content_snippet = "[Hlasová zpráva]"
            
        msg['reply_context'] = {
            'user': original_msg.get('user', 'Někdo'), 
            'content': content_snippet
        }

    with lock: 
        messages.append(msg)
    
    socketio.emit('message', msg)

# --- Routes (beze změny) ---
@app.route('/')
def index():
    # Detekce mobilního zařízení z User-Agent hlavičky
    user_agent = request.headers.get('User-Agent', '').lower()
    is_mobile = ('mobi' in user_agent or 'android' in user_agent or 'iphone' in user_agent)
    
    if is_mobile:
        print("Detekováno mobilní zařízení, servíruji mobile.html")
        return render_template('mobile.html')
    else:
        print("Detekováno desktopové zařízení, servíruji desktop.html")
        return render_template('desktop.html')

@app.route('/static/<path:path>')
def send_static(path): return send_from_directory('static', path)
@app.route('/uploads/<filename>')
def uploaded_file(filename):
    """
    Tato funkce obsluhuje požadavky na soubory ve složce /uploads.
    Například když prohlížeč požádá o /uploads/obrazek.jpg,
    Flask díky této funkci soubor najde a pošle ho zpět.
    """
    return send_from_directory(UPLOAD_FOLDER, filename)

@app.route('/upload', methods=['POST'])
def upload_file():
    if 'file' not in request.files:
        return jsonify({'error': 'No file part'}), 400
    
    file = request.files['file']
    user = request.form.get('user')
    reply_to_id = request.form.get('reply_to_id')
    file_type = request.form.get('type', 'image') # 'image' nebo 'voice'

    if file.filename == '' or not user:
        return jsonify({'error': 'Missing data'}), 400

    original_filename = file.filename if file_type == 'image' else 'voice_message.webm'
    
    # Uložíme soubor (můžeme použít upravenou verzi save_uploaded_file, nebo logiku přímo zde)
    try:
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        safe_filename = secure_filename(original_filename)
        filename = f"{timestamp}_{user}_{safe_filename}"
        filepath = os.path.join(UPLOAD_FOLDER, filename)
        file.save(filepath)
        url = f"/uploads/{filename}"

        # Nyní, když je soubor uložen, vytvoříme zprávu a rozešleme ji přes Socket.IO
        # TOTO JE KLÍČOVÉ: socketio.emit lze volat i z HTTP route
        create_and_broadcast_message(user, {'type': file_type, 'url': url}, reply_to_id)
        
        return jsonify({'success': True}), 200

    except Exception as e:
        print(f"Error while uploading file: {e}")
        return jsonify({'error': 'Server error'}), 500

# --- Socket.IO Handlery (s finálními opravami) ---

def handle_cleanup_for_sid(sid):
    """Centrální funkce pro úklid po uživateli (při disconnect nebo hang_up)."""
    with lock:
        user_info = users.get(sid)
        if not user_info: return

        call_id = user_info.get('current_call')
        if call_id and call_id in calls:
            # Odebereme uživatele z hovoru
            if sid in calls[call_id]['participants']:
                calls[call_id]['participants'].remove(sid)
            
            remaining_participants = calls[call_id]['participants']
            
            # Informujeme ostatní, že odešel
            for peer_sid in remaining_participants:
                emit('peer_hung_up', {'sid': sid}, room=peer_sid)
            
            # Pokud byl hovor prázdný, smažeme ho
            if not remaining_participants:
                del calls[call_id]
            # Resetujeme statusy zbývajících, pokud byl poslední, kdo držel hovor
            elif len(remaining_participants) < 2 and list(remaining_participants)[0] in users:
                 users[list(remaining_participants)[0]]['status'] = 'available'
                 users[list(remaining_participants)[0]]['current_call'] = None
                 
        # Resetujeme status odcházejícího uživatele
        user_info['status'] = 'available'
        user_info['current_call'] = None
        leave_room(call_id, sid)
        

@socketio.on('disconnect')
def on_disconnect():
    print(f"Klient odpojen: {request.sid}")
    leaver_nickname = users.get(request.sid, {}).get('nickname')
    handle_cleanup_for_sid(request.sid)
    with lock:
        if request.sid in users:
            del users[request.sid]
    emit('update_user_list', users, broadcast=True)
    if leaver_nickname:
        system_msg = {'id': str(uuid.uuid4()), 'time': datetime.now().isoformat(), 'user': '🔴 System', 'data': {'type': 'text', 'content': f'{leaver_nickname} disconnected'}}
        with lock: messages.append(system_msg)
        emit('message', system_msg, broadcast=True)

@socketio.on('join')
def on_join(nickname):
    with lock:
        users[request.sid] = {'nickname': nickname, 'status': 'available', 'current_call': None}
        emit('history', messages)
        emit('update_user_list', users, broadcast=True)
    system_msg = {'id': str(uuid.uuid4()), 'time': datetime.now().isoformat(), 'user': '🟢 System', 'data': {'type': 'text', 'content': f'{nickname} connected'}}
    with lock: messages.append(system_msg)
    emit('message', system_msg, broadcast=True)

# --- Chat Handlery (beze změny) ---
@socketio.on('message')
def handle_message(payload): create_and_broadcast_message(payload['user'], payload['data'], payload.get('reply_to_id'))
@socketio.on('delete_message')
def handle_delete(data):
    # (kód je OK, beze změny)
    with lock:
        if (msg_to_delete := find_message(data.get('id'))):
            messages.remove(msg_to_delete)
            if url := msg_to_delete['data'].get('url'):
                try:
                    if os.path.exists(filepath := os.path.join(UPLOAD_FOLDER, os.path.basename(url))):
                        os.remove(filepath)
                except Exception as e: print(f"Nepodařilo se smazat soubor: {e}")
            emit('message_deleted', {'id': data.get('id')}, broadcast=True)
# @socketio.on('image_upload')
# def handle_image_upload(payload):
#     if (url := save_uploaded_file(payload['image_data'], payload['user'], payload['filename'])):
#         create_and_broadcast_message(payload['user'], {'type': 'image', 'url': url}, payload.get('reply_to_id'))
# @socketio.on('voice_upload')
# def handle_voice_upload(payload):
#     if (url := save_uploaded_file(payload['audio_data'], payload['user'], 'voice_message.webm')):
#         create_and_broadcast_message(payload['user'], {'type': 'voice', 'url': url}, payload.get('reply_to_id'))

# --- WebRTC Handlery (s finálními opravami) ---
@socketio.on('call_user')
def call_user(data):
    caller_sid = request.sid
    target_sids = data.get('target_sids', [])
    if not (caller_info := users.get(caller_sid)): return
    call_id = str(uuid.uuid4())
    with lock:
        calls[call_id] = {'participants': {caller_sid}}
        users[caller_sid]['current_call'] = call_id
    join_room(call_id)
    for sid in target_sids:
        if sid in users and users[sid]['status'] == 'available':
            emit('incoming_call', {
                'from_sid': caller_sid, 'from_nickname': caller_info['nickname'],
                'is_group_call': len(target_sids) > 1, 'call_id': call_id
            }, room=sid)

@socketio.on('answer_call')
def answer_call(data):
    callee_sid = request.sid
    call_id = data.get('call_id')
    if not call_id or call_id not in calls: return
    with lock:
        current_participants = list(calls[call_id]['participants'])
        for participant_sid in current_participants:
            emit('user_joined_call', {
                'new_peer_sid': callee_sid, 'new_peer_nickname': users[callee_sid]['nickname']
            }, room=participant_sid)
        join_room(call_id)
        calls[call_id]['participants'].add(callee_sid)
        emit('call_answered', {
            'existing_participants': {sid: users[sid] for sid in current_participants}
        }, room=callee_sid)
        for sid in calls[call_id]['participants']:
            if sid in users:
                users[sid]['status'] = 'in-call'
                users[sid]['current_call'] = call_id
        emit('update_user_list', users, broadcast=True)

@socketio.on('hang_up')
def hang_up(data):
    leaver_sid = request.sid
    call_id = users.get(leaver_sid, {}).get('current_call')
    if not call_id: return
    
    # Získáme všechny účastníky PŘED jakýmikoli změnami
    with lock:
        participants_at_start = list(calls.get(call_id, {}).get('participants', []))

    # Uklidíme po odcházejícím
    handle_cleanup_for_sid(leaver_sid)
    
    # Resetujeme statusy všech ostatních účastníků tohoto hovoru
    with lock:
        for sid in participants_at_start:
            if sid in users:
                users[sid]['status'] = 'available'
                users[sid]['current_call'] = None
    
    emit('update_user_list', users, broadcast=True)


@socketio.on('reject_call')
def reject_call(data):
    if (caller_sid := data.get('caller_sid')) in users:
        emit('call_rejected', {'from_sid': request.sid, 'from_nickname': users.get(request.sid,{}).get('nickname', 'Někdo')}, room=caller_sid)

# --- Signalizační přeposílání (beze změny) ---
@socketio.on('webrtc_offer')
def handle_offer(data): emit('webrtc_offer', {**data, 'from_sid': request.sid}, room=data['target_sid'])
@socketio.on('webrtc_answer')
def handle_answer(data): emit('webrtc_answer', {**data, 'from_sid': request.sid}, room=data['target_sid'])
@socketio.on('webrtc_ice_candidate')
def handle_ice_candidate(data): emit('webrtc_ice_candidate', {**data, 'from_sid': request.sid}, room=data['target_sid'])

if __name__ == '__main__':
    try:
        socketio.run(app, host='0.0.0.0', port=5000, 
                     keyfile='key.pem', certfile='cert.pem')
    except FileNotFoundError:
        print("\nCHYBA: Soubory 'key.pem' a 'cert.pem' nebyly nalezeny. Spouštím v HTTP režimu.\n")
        socketio.run(app, host='0.0.0.0', port=5000)
