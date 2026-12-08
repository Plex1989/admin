export default async function handler(req, res) {
    if (req.method !== "GET" && req.method !== "POST") {
        return res.status(405).json({ ok: false, error: "Método no permitido" });
    }

    const PLEX_TOKEN = process.env.PLEX_TOKEN || "Xx8zPKbRHrAE1r8VMRDp";
    const PLEX_SERVER_URL = process.env.PLEX_SERVER_URL || "https://plex.videolatino.net";

    const xmlHeaders = {
        "X-Plex-Token": PLEX_TOKEN,
        "X-Plex-Client-Identifier": "pixel-studio-admin",
        "Accept": "application/xml"
    };

    const jsonHeaders = {
        "X-Plex-Token": PLEX_TOKEN,
        "X-Plex-Client-Identifier": "pixel-studio-admin",
        "Accept": "application/json"
    };

    try {
        // 1. Obtener todos los amigos de plex.tv para mapear: email <-> userId <-> username (ej. PPLEX0300)
        const emailToUser = {};
        const usernameToEmail = {};
        const plexIdToEmail = {};

        const resUsers = await fetch("https://plex.tv/api/users", { headers: xmlHeaders });
        if (resUsers.ok) {
            const xmlUsers = await resUsers.text();
            const userRegex = /<User\b([^>]*)>/gi;
            let uMatch;
            while ((uMatch = userRegex.exec(xmlUsers)) !== null) {
                const attrs = uMatch[1];
                const id = (attrs.match(/\bid="([^"]+)"/i) || [])[1];
                const email = ((attrs.match(/\bemail="([^"]+)"/i) || [])[1] || "").trim().toLowerCase();
                const username = ((attrs.match(/\busername="([^"]+)"/i) || [])[1] || "").trim().toLowerCase();
                const title = ((attrs.match(/\btitle="([^"]+)"/i) || [])[1] || "").trim().toLowerCase();

                if (email) {
                    emailToUser[email] = { id, username, title };
                    if (id) plexIdToEmail[String(id)] = email;
                    if (username) usernameToEmail[username] = email;
                    if (title) usernameToEmail[title] = email;
                }
            }
        }

        // 2. Obtener cuentas locales del servidor Plex (/accounts) para cruzar accountID local <-> username <-> email
        const localAccountIdToEmail = { ...plexIdToEmail };
        try {
            const resAccounts = await fetch(`${PLEX_SERVER_URL}/accounts`, { headers: jsonHeaders });
            if (resAccounts.ok) {
                const dataAcc = await resAccounts.json();
                const accounts = (dataAcc?.MediaContainer?.Account) || [];
                for (const acc of accounts) {
                    const accId = String(acc.id);
                    const accName = (acc.name || "").trim().toLowerCase();
                    if (accName && usernameToEmail[accName]) {
                        localAccountIdToEmail[accId] = usernameToEmail[accName];
                    }
                }
            }
        } catch (_) {}

        // Mapa final: email -> timestamp unix (segundos) de última actividad vista en el servidor
        const ultimaActividadPorEmail = {};
        const registrarActividad = (email, unixSeconds) => {
            if (!email || !unixSeconds) return;
            const prev = ultimaActividadPorEmail[email] || 0;
            if (unixSeconds > prev) {
                ultimaActividadPorEmail[email] = unixSeconds;
            }
        };

        // 3. Revisar quién está reproduciendo AHORA MISMO (/status/sessions)
        const ahoraUnix = Math.floor(Date.now() / 1000);
        try {
            const resNow = await fetch(`${PLEX_SERVER_URL}/status/sessions`, { headers: jsonHeaders });
            if (resNow.ok) {
                const dataNow = await resNow.json();
                const metas = (dataNow?.MediaContainer?.Metadata) || [];
                for (const item of metas) {
                    const userTitle = (item?.User?.title || "").trim().toLowerCase();
                    const userId = String(item?.User?.id || "");
                    const email = localAccountIdToEmail[userId] || usernameToEmail[userTitle];
                    if (email) registrarActividad(email, ahoraUnix);
                }
            }
        } catch (_) {}

        // 4. Revisar historial real de reproducciones de los últimos 45 días (/status/sessions/history/all)
        const hace45DiasUnix = ahoraUnix - (45 * 24 * 60 * 60);
        const resHist = await fetch(
            `${PLEX_SERVER_URL}/status/sessions/history/all?sort=viewedAt:desc&viewedAt>=${hace45DiasUnix}`,
            { headers: jsonHeaders }
        );

        let historialLeido = false;
        if (resHist.ok) {
            historialLeido = true;
            const dataHist = await resHist.json();
            const registros = (dataHist?.MediaContainer?.Metadata) || [];
            for (const row of registros) {
                const accId = String(row.accountID || "");
                const viewedAt = Number(row.viewedAt || 0);
                const email = localAccountIdToEmail[accId];
                if (email && viewedAt) {
                    registrarActividad(email, viewedAt);
                }
            }
        }

        return res.status(200).json({
            ok: true,
            ahoraUnix,
            historialLeido,
            totalUsuariosMapeados: Object.keys(emailToUser).length,
            ultimaActividadPorEmail
        });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
}
