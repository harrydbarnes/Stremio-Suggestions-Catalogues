const express = require('express');
const cors = require('cors');
const axios = require('axios');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const path = require('path');

const app = express();
const port = process.env.PORT || 7000;

app.use(cors());
app.use(express.static('public'));

// Helper to search Cinemeta
async function resolveCinemeta(title, year) {
    try {
        const query = encodeURIComponent(`${title} ${year || ''}`.trim());
        const url = `https://v3-cinemeta.strem.io/catalog/movie/top/search=${query}.json`;
        const response = await axios.get(url);
        if (response.data && response.data.metas && response.data.metas.length > 0) {
            return response.data.metas[0];
        }
    } catch (error) {
        console.error(`Error searching Cinemeta for ${title}:`, error.message);
    }
    return null;
}

// Helper to call Gemini
async function getGeminiSuggestions(prompt, apiKey) {
    try {
        const genAI = new GoogleGenerativeAI(apiKey);
        const model = genAI.getGenerativeModel({ model: "gemini-1.5-flash" });

        const fullPrompt = `You are a movie recommendation engine. Based on the request "${prompt}", suggest 10 movies. Return a JSON array of objects, where each object has a "title" and "year" property. Do not include any markdown formatting or extra text.`;

        const result = await model.generateContent(fullPrompt);
        const response = await result.response;
        const text = response.text();

        // Clean up markdown code blocks if present
        const jsonText = text.replace(/```json/g, '').replace(/```/g, '').trim();
        return JSON.parse(jsonText);
    } catch (error) {
        console.error("Error calling Gemini:", error.message);
        return [];
    }
}

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/:config/manifest.json', (req, res) => {
    const configStr = req.params.config;
    let config;
    try {
        config = JSON.parse(Buffer.from(configStr, 'base64').toString());
    } catch (e) {
        res.status(400).send('Invalid configuration');
        return;
    }

    const catalogs = (config.catalogs || []).map(c => ({
        id: c.id,
        name: c.name,
        type: 'movie',
        extra: [{ name: 'genre' }] // Just in case, though we rely on ID
    }));

    const manifest = {
        id: 'org.stremio.gemini.suggestions',
        version: '1.0.0',
        name: 'Gemini Suggestions',
        description: 'AI-powered movie suggestions using Gemini',
        resources: ['catalog'],
        types: ['movie'],
        catalogs: catalogs
    };

    res.json(manifest);
});

const catalogHandler = async (req, res) => {
    const { config: configStr, type, id } = req.params;

    if (type !== 'movie') {
        return res.json({ metas: [] });
    }

    let config;
    try {
        config = JSON.parse(Buffer.from(configStr, 'base64').toString());
    } catch (e) {
        return res.status(400).send('Invalid configuration');
    }

    // Find the requested catalog
    const catalog = (config.catalogs || []).find(c => c.id === id);
    if (!catalog) {
        return res.json({ metas: [] });
    }

    const suggestions = await getGeminiSuggestions(catalog.prompt, config.gemini_key);

    // Resolve metadata in parallel
    const metaPromises = suggestions.map(s => resolveCinemeta(s.title, s.year));
    const resolvedMetas = await Promise.all(metaPromises);

    // Filter out nulls
    let metas = resolvedMetas.filter(m => m !== null);

    // Randomize if requested
    if (config.randomize) {
        for (let i = metas.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [metas[i], metas[j]] = [metas[j], metas[i]];
        }
    }

    res.json({ metas });
};

app.get('/:config/catalog/:type/:id.json', catalogHandler);
app.get('/:config/catalog/:type/:id/:extra.json', catalogHandler);

app.listen(port, () => {
    console.log(`Stremio Suggestions Catalogues Addon listening on port ${port}`);
});
