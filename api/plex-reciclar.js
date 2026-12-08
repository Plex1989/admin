export default async function handler(req, res) {
    if (req.method !== "POST") {
        return res.status(405).json({ ok: false, error: "Método no permitido" });
    }

    const { emailViejo, emailNuevo, enviarInvitacion = true } = req.body || {};
    const PLEX_TOKEN = process.env.PLEX_TOKEN || "Xx8zPKbRHrAE1r8VMRDp";

    if (!emailViejo || !emailNuevo) {
        return res.status(400).json({ ok: false, error: "Faltan los correos viejo o nuevo" });
    }

    const viejoTarget = emailViejo.trim().toLowerCase();
    const nuevoTarget = emailNuevo.trim().toLowerCase();

    const plexHeaders = {
        "X-Plex-Token": PLEX_TOKEN,
        "X-Plex-Client-Identifier": "pixel-studio-admin",
        "Accept": "application/xml"
    };

    let eliminados = [];
    let invitadoOk = false;
    let errorInvitacion = null;

    try {
        // 1. Obtener tu servidor (machineIdentifier) y los IDs de tus bibliotecas
        const resServers = await fetch("https://plex.tv/api/servers", { headers: plexHeaders });
        if (!resServers.ok) {
            return res.status(500).json({ ok: false, error: `Token inválido o error en Plex (HTTP ${resServers.status})` });
        }
        const xmlServers = await resServers.text();

        const serverBlockRegex = /<Server\b([^>]*)>([\s\S]*?)<\/Server>|<Server\b([^>]*)\/>/gi;
        let machineId = null;
        let sectionIds = [];
        let sbMatch;

        while ((sbMatch = serverBlockRegex.exec(xmlServers)) !== null) {
            const attrs = sbMatch[1] || sbMatch[3] || "";
            const inner = sbMatch[2] || "";
            if (/\bowned="1"/i.test(attrs)) {
                const mId = attrs.match(/\bmachineIdentifier="([^"]+)"/i);
                if (mId) {
                    machineId = mId[1];
                    const secRegex = /<Section\b[^>]*\bid="(\d+)"/gi;
                    let secMatch;
                    while ((secMatch = secRegex.exec(inner)) !== null) {
                        sectionIds.push(Number(secMatch[1]));
                    }
                    break;
                }
            }
        }

        if (!machineId) {
            return res.status(500).json({ ok: false, error: "No se encontró un servidor propio con este PLEX_TOKEN" });
        }

        // 2. Quitar bibliotecas compartidas al correo viejo
        const resShared = await fetch(`https://plex.tv/api/servers/${machineId}/shared_servers`, {
            headers: plexHeaders
        });
        if (resShared.ok) {
            const xmlShared = await resShared.text();
            const tagRegex = /<SharedServer\b([^>]*)>/gi;
            let sMatch;
            while ((sMatch = tagRegex.exec(xmlShared)) !== null) {
                const attrs = sMatch[1];
                const idMatch = attrs.match(/\bid="([^"]+)"/i);
                const mailMatch = attrs.match(/\bemail="([^"]+)"/i);

                if (idMatch && mailMatch && mailMatch[1].trim().toLowerCase() === viejoTarget) {
                    const delRes = await fetch(
                        `https://plex.tv/api/servers/${machineId}/shared_servers/${idMatch[1]}`,
                        { method: "DELETE", headers: plexHeaders }
                    );
                    if (delRes.ok) eliminados.push("Bibliotecas retiradas");
                }
            }
        }

        // 3. Eliminar correo viejo de Amigos en plex.tv
        const resUsers = await fetch("https://plex.tv/api/users", { headers: plexHeaders });
        if (resUsers.ok) {
            const xmlUsers = await resUsers.text();
            const userRegex = /<User\b([^>]*)>/gi;
            let uMatch;
            while ((uMatch = userRegex.exec(xmlUsers)) !== null) {
                const attrs = uMatch[1];
                const idMatch = attrs.match(/\bid="([^"]+)"/i);
                const mailMatch = attrs.match(/\bemail="([^"]+)"/i);

                if (idMatch && mailMatch && mailMatch[1].trim().toLowerCase() === viejoTarget) {
                    await fetch(`https://plex.tv/api/friends/${idMatch[1]}`, {
                        method: "DELETE",
                        headers: plexHeaders
                    });
                    eliminados.push("Eliminado de Amigos");
                }
            }
        }

        // 4. Cancelar invitación pendiente del correo viejo si no la había aceptado
        const resInvites = await fetch("https://plex.tv/api/invites/requested", { headers: plexHeaders });
        if (resInvites.ok) {
            const xmlInvites = await resInvites.text();
            const invRegex = /<Invite\b([^>]*)>/gi;
            let iMatch;
            while ((iMatch = invRegex.exec(xmlInvites)) !== null) {
                const attrs = iMatch[1];
                const idMatch = attrs.match(/\bid="([^"]+)"/i);
                const mailMatch = attrs.match(/\bemail="([^"]+)"/i);

                if (idMatch && mailMatch && mailMatch[1].trim().toLowerCase() === viejoTarget) {
                    await fetch(`https://plex.tv/api/invites/requested/${idMatch[1]}?friend=0&server=1&home=0`, {
                        method: "DELETE",
                        headers: plexHeaders
                    });
                    eliminados.push("Invitación vieja cancelada");
                }
            }
        }

        // 5. Enviar invitación automática al nuevo correo (+01, +02, etc.)
        if (enviarInvitacion) {
            const invitePayload = {
                server_id: machineId,
                shared_server: {
                    library_section_ids: sectionIds,
                    invited_email: nuevoTarget
                },
                sharing_settings: {
                    allowSync: "0",
                    allowCameraUpload: "0",
                    allowChannels: "0"
                }
            };

            const resNewInvite = await fetch(`https://plex.tv/api/servers/${machineId}/shared_servers`, {
                method: "POST",
                headers: {
                    "X-Plex-Token": PLEX_TOKEN,
                    "X-Plex-Client-Identifier": "pixel-studio-admin",
                    "Content-Type": "application/json",
                    "Accept": "application/xml"
                },
                body: JSON.stringify(invitePayload)
            });

            if (resNewInvite.ok) {
                invitadoOk = true;
            } else {
                const txtErr = await resNewInvite.text();
                errorInvitacion = `Plex respondió ${resNewInvite.status}: ${txtErr.slice(0, 140)}`;
            }
        }

        return res.status(200).json({
            ok: true,
            viejoEliminado: eliminados.length > 0,
            detallesBaja: eliminados,
            nuevoInvitado: invitadoOk,
            errorInvitacion
        });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
}
