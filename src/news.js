import './firebase-init.js';
import {
    getFirestore,
    collection,
    addDoc,
    query,
    orderBy,
    onSnapshot,
    limit,
    serverTimestamp,
} from 'firebase/firestore';

const db = getFirestore();
const NEWS_COL = 'news';

const GROQ_API_KEY = import.meta.env.VITE_GROQ_API_KEY;
const GROQ_API_URL = 'https://api.groq.com/openai/v1/chat/completions';
const MODEL = 'llama-3.3-70b-versatile';

const VERIFY_PROMPT = `You are a strict news verification AI for a disaster management platform called SathiAI. Your job is to determine if a submitted news headline and article content is AUTHENTIC and VERIFIABLE.

You must analyze the news and respond with ONLY a valid JSON object (no other text, no markdown, no code blocks) in this exact format:
{"verified": true/false, "confidence": 0-100, "verdict": "your explanation", "category": "Disaster/Weather/Safety/Government/Health/Environment/Technology/General", "sources": "list of sources that could verify this"}

VERIFICATION RULES (BE STRICT):
1. The news MUST be about a REAL, VERIFIABLE event or fact
2. If the news contains sensationalist language ("shocking!", "unbelievable!", "you won't believe!"), mark as NOT verified
3. If the news sounds like a rumor, forwarded WhatsApp message, or conspiracy theory, mark as NOT verified
4. If the news references specific dates, locations, officials, or agencies — that's a good sign of authenticity
5. If the news is about disasters, emergencies, weather, government actions, health updates — and sounds plausible with specific details — mark as verified
6. News must have enough detail to be verifiable. Very short or vague submissions should NOT be verified
7. Clearly fake, satirical, or misleading content must be blocked
8. If you cannot determine authenticity with reasonable confidence, mark as NOT verified — err on the side of caution
9. Minimum confidence for verified news should be 65%

IMPORTANT: Respond with ONLY the JSON object. No explanation outside the JSON.`;

/**
 * Verify news using Groq AI (real AI verification)
 */
export async function verifyNewsWithAI(headline, content) {
    if (!GROQ_API_KEY) {
        throw new Error('AI verification not configured. Please add VITE_GROQ_API_KEY to your .env file.');
    }

    const userMessage = `HEADLINE: ${headline}\n\nCONTENT: ${content}`;

    const response = await fetch(GROQ_API_URL, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${GROQ_API_KEY}`,
        },
        body: JSON.stringify({
            model: MODEL,
            messages: [
                { role: 'system', content: VERIFY_PROMPT },
                { role: 'user', content: userMessage },
            ],
            temperature: 0.2,
            max_tokens: 512,
            top_p: 0.9,
        }),
    });

    if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(errData.error?.message || `AI verification failed: ${response.status}`);
    }

    const data = await response.json();
    const raw = data.choices?.[0]?.message?.content || '';

    // Parse JSON from the AI response
    let result;
    try {
        // Try to extract JSON from the response (handle cases where AI wraps in code blocks)
        const jsonMatch = raw.match(/\{[\s\S]*\}/);
        if (!jsonMatch) throw new Error('No JSON found');
        result = JSON.parse(jsonMatch[0]);
    } catch {
        // If AI didn't return valid JSON, default to NOT verified
        return {
            verified: false,
            confidence: 30,
            verdict: 'AI could not process this news for verification. Please provide more details and try again.',
            category: 'General',
            sources: 'Unable to cross-reference with any sources.',
        };
    }

    // Ensure all fields exist with defaults
    return {
        verified: result.verified === true,
        confidence: Math.min(100, Math.max(0, parseInt(result.confidence) || 30)),
        verdict: result.verdict || 'Could not determine authenticity.',
        category: result.category || 'General',
        sources: result.sources || 'No sources available.',
    };
}

export async function saveNews({ headline, content, category, user, aiVerdict, aiConfidence, aiSources }) {
    const docRef = await addDoc(collection(db, NEWS_COL), {
        headline,
        content,
        category,
        userId: user.uid,
        userName: user.displayName || 'Anonymous',
        userAvatar: user.photoURL || '',
        verified: true,
        aiVerdict,
        aiConfidence,
        aiSources,
        createdAt: serverTimestamp(),
    });
    return docRef.id;
}

export function listenToNews(callback) {
    const q = query(
        collection(db, NEWS_COL),
        orderBy('createdAt', 'desc'),
        limit(50)
    );
    return onSnapshot(q, (snapshot) => {
        const newsList = [];
        snapshot.forEach((doc) => {
            newsList.push({ id: doc.id, ...doc.data() });
        });
        callback(newsList);
    });
}

export function formatNewsTime(timestamp) {
    if (!timestamp) return 'Just now';
    const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
    const now = new Date();
    const diff = Math.floor((now - date) / 1000);
    if (diff < 60) return 'Just now';
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}
