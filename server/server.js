const express = require('express');
const admin = require('firebase-admin');
const path = require('path');
const https = require('https');
const fs = require('fs');

const serviceAccountPath =
    process.env.GOOGLE_APPLICATION_CREDENTIALS ||
    process.env.SERVICE_ACCOUNT_KEY_PATH ||
    path.join(__dirname, 'serviceAccountKey.json');

if (!fs.existsSync(serviceAccountPath)) {
    throw new Error(
        `Missing Firebase service account JSON. Set GOOGLE_APPLICATION_CREDENTIALS or SERVICE_ACCOUNT_KEY_PATH, or place serviceAccountKey.json in ${__dirname}.`
    );
}

// Initialize Firebase Admin
const serviceAccount = require(serviceAccountPath);
admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
    projectId: process.env.FIREBASE_PROJECT_ID || serviceAccount.project_id,
});

const db = admin.firestore();
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ============ NDMA EARTHQUAKE PROXY (bypasses CORS) ============
app.get('/api/ndma/earthquakes', (req, res) => {
    const options = {
        hostname: 'sachet.ndma.gov.in',
        path: '/cap_public_website/FetchEarthquakeAlerts',
        method: 'GET',
        headers: {
            'User-Agent': 'Mozilla/5.0',
            'Accept': 'application/json',
        },
        timeout: 10000,
    };
    const request = https.request(options, (response) => {
        let body = '';
        response.on('data', chunk => body += chunk);
        response.on('end', () => {
            try {
                const data = JSON.parse(body);
                res.set('Access-Control-Allow-Origin', '*');
                res.json(data);
            } catch {
                res.status(502).json({ error: 'Invalid response from NDMA', raw: body.substring(0, 200) });
            }
        });
    });
    request.on('error', err => res.status(503).json({ error: err.message }));
    request.on('timeout', () => { request.destroy(); res.status(504).json({ error: 'NDMA timeout' }); });
    request.end();
});

// ============ ADMIN PAGE ============
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

// ============ SEND NOTIFICATION TO ALL USERS ============
app.post('/api/send-notification', async (req, res) => {
    try {
        const { title, body, type } = req.body;
        if (!title || !body) {
            return res.status(400).json({ error: 'Title and body are required' });
        }

        const message = {
            topic: 'all_users',
            data: {
                title: title,
                body: body,
                type: type || 'general'
            },
            android: {
                priority: 'high',
                notification: {
                    title: title,
                    body: body,
                    color: type === 'disaster' ? '#EF4444' : type === 'emergency' ? '#3B82F6' : '#8B5CF6',
                    sound: 'default',
                    channelId: 'sathiai_alerts'
                }
            }
        };

        const response = await admin.messaging().send(message);
        console.log('Notification sent:', response);

        // Save to Firestore
        await db.collection('notifications').add({
            title, body, type: type || 'general',
            sentAt: admin.firestore.FieldValue.serverTimestamp(),
            messageId: response
        });

        res.json({ success: true, messageId: response });
    } catch (err) {
        console.error('Send error:', err);
        res.status(500).json({ error: err.message });
    }
});

// ============ GET NOTIFICATION HISTORY ============
app.get('/api/notifications', async (req, res) => {
    try {
        const snap = await db.collection('notifications')
            .orderBy('sentAt', 'desc').limit(50).get();
        const notifications = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        res.json(notifications);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============ LISTEN FOR NEW DISASTERS & EMERGENCIES ============
let disasterListener = null;
let emergencyListener = null;

function startFirestoreListeners() {
    // Listen for new disasters
    disasterListener = db.collection('disasters')
        .orderBy('createdAt', 'desc')
        .limit(1)
        .onSnapshot(async (snap) => {
            snap.docChanges().forEach(async (change) => {
                if (change.type === 'added') {
                    const data = change.doc.data();
                    // Skip if already notified
                    if (data._notified) return;

                    const title = `⚠️ New Disaster: ${data.title || data.type || 'Unknown'}`;
                    const body = `${data.description || ''}\n📍 ${data.address || 'Unknown location'}`;

                    try {
                        await admin.messaging().send({
                            topic: 'all_users',
                            data: { title, body, type: 'disaster' },
                            android: {
                                priority: 'high',
                                notification: {
                                    title, body,
                                    color: '#EF4444',
                                    sound: 'default',
                                    channelId: 'sathiai_alerts'
                                }
                            }
                        });

                        // Mark as notified
                        await change.doc.ref.update({ _notified: true });
                        console.log('Auto-notified disaster:', data.title || data.type);
                    } catch (err) {
                        console.error('Auto-notify disaster error:', err);
                    }
                }
            });
        });

    // Listen for new emergencies
    emergencyListener = db.collection('emergencies')
        .orderBy('createdAt', 'desc')
        .limit(1)
        .onSnapshot(async (snap) => {
            snap.docChanges().forEach(async (change) => {
                if (change.type === 'added') {
                    const data = change.doc.data();
                    if (data._notified) return;

                    const title = `🚨 Emergency: ${data.title || data.type || 'Unknown'}`;
                    const body = `${data.description || ''}\n📍 ${data.address || 'Unknown location'}`;

                    try {
                        await admin.messaging().send({
                            topic: 'all_users',
                            data: { title, body, type: 'emergency' },
                            android: {
                                priority: 'high',
                                notification: {
                                    title, body,
                                    color: '#3B82F6',
                                    sound: 'default',
                                    channelId: 'sathiai_alerts'
                                }
                            }
                        });

                        await change.doc.ref.update({ _notified: true });
                        console.log('Auto-notified emergency:', data.title || data.type);
                    } catch (err) {
                        console.error('Auto-notify emergency error:', err);
                    }
                }
            });
        });

    console.log('Firestore listeners active — auto-notifications enabled');
}

// ============ START SERVER ============
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`\n  SathiAI Notification Server running on http://localhost:${PORT}\n`);
    startFirestoreListeners();
});
