const PLEX_TOKEN = "Xx8zPKbRHrAE1r8VMRDp";

const PLEX_HEADERS = {
  "X-Plex-Token": PLEX_TOKEN,
  "X-Plex-Client-Identifier": "pixel-studio-admin-panel",
  "X-Plex-Product": "Pixel Studio Admin",
  "X-Plex-Version": "1.0.0"
};

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Método no permitido" });
  }

  try {
    const { emailViejo, emailNuevo, enviarInvitacion } = req.body || {};

    if (!emailViejo) {
      return res.status(400).json({ ok: false, error: "Falta emailViejo" });
    }

    // 1. Obtener el servidor Plex propio
    const resSrv = await fetch("https://plex.tv/api/v2/resources?includeHttps=1", {
      headers: { ...PLEX_HEADERS, Accept: "application/json" }
    });

    if (!resSrv.ok) {
      throw new Error(`Error consultando servidores en Plex (HTTP ${resSrv.status})`);
    }

    const recursos = await resSrv.json();
    const servidorPropio = Array.isArray(recursos)
      ? recursos.find(r => r.owned === true && String(r.provides || "").includes("server"))
      : null;

    if (!servidorPropio || !servidorPropio.clientIdentifier) {
      return res.status(404).json({
        ok: false,
        error: "No se encontró un servidor propio con este PLEX_TOKEN"
      });
    }

    const machineIdentifier = servidorPropio.clientIdentifier;

    // 2. Buscar al usuario viejo en la lista de amigos/compartidos y eliminarlo
    let viejoEliminado = false;
    const resUsers = await fetch("https://plex.tv/api/users", {
      headers: PLEX_HEADERS
    });

    if (resUsers.ok) {
      const xml = await resUsers.text();
      const emailBuscado = String(emailViejo).trim().toLowerCase();
      const userTags = xml.match(/<User\b[^>]*>/gi) || [];

      for (const tag of userTags) {
        const idMatch = tag.match(/\bid="([^"]+)"/i);
        const emailMatch = tag.match(/\bemail="([^"]+)"/i);
        if (idMatch && emailMatch && emailMatch[1].trim().toLowerCase() === emailBuscado) {
          const userId = idMatch[1];
          const resDel = await fetch(`https://plex.tv/api/friends/${userId}`, {
            method: "DELETE",
            headers: PLEX_HEADERS
          });
          if (resDel.ok) {
            viejoEliminado = true;
          }
          break;
        }
      }
    }

    // 3. Enviar invitación al nuevo correo (si está marcado)
    let nuevoInvitado = false;
    let errorInvitacion = null;

    if (enviarInvitacion && emailNuevo) {
      try {
        const resInv = await fetch("https://plex.tv/api/v2/shared_servers", {
          method: "POST",
          headers: {
            ...PLEX_HEADERS,
            "Content-Type": "application/json",
            Accept: "application/json"
          },
          body: JSON.stringify({
            machineIdentifier,
            invitedEmail: String(emailNuevo).trim(),
            librarySectionIds: []
          })
        });

        if (resInv.ok) {
          nuevoInvitado = true;
        } else {
          const txtErr = await resInv.text();
          errorInvitacion = `HTTP ${resInv.status}: ${txtErr.slice(0, 120)}`;
        }
      } catch (e) {
        errorInvitacion = e.message;
      }
    }

    return res.status(200).json({
      ok: true,
      viejoEliminado,
      nuevoInvitado,
      errorInvitacion
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err.message || "Error interno en /api/plex-reciclar"
    });
  }
};
