# Offline LAN chat
This repository contains gemini generated code to run a python server that enables users in the same LAN to chat and call in browser.

I strongly advise against use in production as there are probably all the possible vulnerabilities in this code.

It is mainly a proof of concept for offline LAN chatting.

## Motivation
I frequently travel by lowcost airlines with my friends and we don't want to pay extra to sit close to each other. I wanted to find a reliable app that would allow us to chat offline.
The only working solutions that I was able to find were using Bluetooth which is terribly slow.

## How does it work?
The code is catastrophically terrible. There is the server script `chat.py` that serves `mobile.html` or `desktop.html` depending on the device.
`mobile.html` contains old code that was trying to make it responsive but after several hours of forcing gemini to try to make it responsive I gave up and ended up with this design.
`chat.py` uses Flask for the API. The chat works via socketio and I dodn't even care to look how the videocalls work.
It is mandatory to use HTTPS as browsers require a "safe context" to grant access to mic and camera. Without HTTPS this would only work on `localhost`.
However it is sufficient just to generate a self-signed certificate (CAs wouldn't even be possible without internet access) and skip the warnings in the browser.
All the static files are publicly accessible libraries that had to be downloaded in order to make it possible to work offline.

The only use case that I can think of is to use it on an airplane with friends on your hotspot. It is meant to be run in Termux.

## How to run it
Clone or download this repo.

```bash
cd lan-chat
```

Create a virtual environment
```bash
python -m venv venv
. venv/bin/activate
```

Install requirements
```bash
pip install -r requirements
```

Generate a certificate
```bash
openssl req -x509 -newkey rsa:4096 -nodes -keyout key.pem -out cert.pem -days 365
```

Run the server
```bash
python chat.py
```

Open the app in browser <br>
https://{HOST-IP}:5000
