const PLEX_TOKEN = "Xx8zPKbRHrAE1r8VMRDp";

const PLEX_HEADERS = {
  "X-Plex-Token": PLEX_TOKEN,
  "X-Plex-Client-Identifier": "pixel-studio-admin-panel",
  "X-Plex-Product": "Pixel Studio Admin",
  "X-Plex-Version": "1.0.0"
};

function normalizarEmailBase(email) {
  return String(email || "")
    .trim()
    .toLowerCase()
    .replace(/\+\d+(?=@)/, "");
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Método no permitido" });
  }

  try {
    const { emailViejo, emailNuevo, enviarInvitacion } = req.body || {};

    if (!emailViejo) {
      return res.status(400).json({ ok: false, error: "Falta emailViejo" });
    }

    const emailBaseBuscado = normalizarEmailBase(emailViejo);
    const emailNuevoNorm = String(emailNuevo || "").trim().toLowerCase();

    const coincideFamiliaVieja = (email) => {
      const e = String(email || "").trim().toLowerCase();
      if (!e || e === emailNuevoNorm) return false;
      return normalizarEmailBase(e) === emailBaseBuscado;
    };

    // 1. Obtener TODOS los servidores Plex propios
    const resSrv = await fetch(`https://plex.tv/api/v2/resources?includeHttps=1&X-Plex-Token=${PLEX_TOKEN}`, {
      headers: { ...PLEX_HEADERS, Accept: "application/json" }
    });

    if (!resSrv.ok) {
      throw new Error(`Error consultando servidores en Plex (HTTP ${resSrv.status})`);
    }

    const recursos = await resSrv.json();
    const servidoresPropios = Array.isArray(recursos)
      ? recursos.filter(r => r.owned === true && String(r.provides || "").includes("server") && r.clientIdentifier)
      : [];

    if (servidoresPropios.length === 0) {
      return res.status(404).json({
        ok: false,
        error: "No se encontró un servidor propio con este PLEX_TOKEN"
      });
    }

    // 2. Buscar TODOS los usuarios de esa cuenta (original, +01, +02, +03...) en /api/users
    const userIdsEncontrados = new Set();
    const resUsers = await fetch(`https://plex.tv/api/users?X-Plex-Token=${PLEX_TOKEN}`, {
      headers: PLEX_HEADERS
    });

    if (resUsers.ok) {
      const xmlUsers = await resUsers.text();
      const userTags = xmlUsers.match(/<User\b[^>]*>/gi) || [];
      for (const tag of userTags) {
        const idMatch = tag.match(/\bid="([^"]+)"/i);
        const emailMatch = tag.match(/\bemail="([^"]+)"/i);
        if (idMatch && emailMatch && coincideFamiliaVieja(emailMatch[1])) {
          userIdsEncontrados.add(idMatch[1]);
        }
      }
    }

    let viejoEliminado = false;
    const detallesBorrado = [];

    // 3. Revocar acceso a bibliotecas en TODOS los servidores propios para cualquier ciclo viejo
    for (const srv of servidoresPropios) {
      const resShared = await fetch(
        `https://plex.tv/api/servers/${srv.clientIdentifier}/shared_servers?X-Plex-Token=${PLEX_TOKEN}`,
        { headers: PLEX_HEADERS }
      );

      if (!resShared.ok) continue;

      const xmlShared = await resShared.text();
      const sharedTags = xmlShared.match(/<SharedServer\b[^>]*>/gi) || [];

      for (const tag of sharedTags) {
        const idMatch = tag.match(/\bid="([^"]+)"/i);
        const emailMatch = tag.match(/\bemail="([^"]+)"/i);
        const userIdMatch = tag.match(/\buserID="([^"]+)"/i);

        const coincideEmail = emailMatch && coincideFamiliaVieja(emailMatch[1]);
        const coincideUserId = userIdMatch && userIdsEncontrados.has(userIdMatch[1]);

        if (idMatch && (coincideEmail || coincideUserId)) {
          const sharedServerId = idMatch[1];
          if (userIdMatch) userIdsEncontrados.add(userIdMatch[1]);

          const resDelShare = await fetch(
            `https://plex.tv/api/servers/${srv.clientIdentifier}/shared_servers/${sharedServerId}?X-Plex-Token=${PLEX_TOKEN}`,
            {
              method: "DELETE",
              headers: PLEX_HEADERS
            }
          );

          detallesBorrado.push(`shared_server(${srv.name}): HTTP ${resDelShare.status}`);
          if (resDelShare.ok) {
            viejoEliminado = true;
          }
        }
      }
    }

    // 4. Eliminar también de Amigos (v2 y v1) todos los IDs encontrados
    for (const uid of userIdsEncontrados) {
      const rClientV2 = await fetch(
        `https://clients.plex.tv/api/v2/friends/${uid}?X-Plex-Token=${PLEX_TOKEN}`,
        {
          method: "DELETE",
          headers: { ...PLEX_HEADERS, Accept: "application/json" }
        }
      ).catch(() => null);

      if (rClientV2) {
        detallesBorrado.push(`clients_v2(${uid}): HTTP ${rClientV2.status}`);
        if (rClientV2.ok) viejoEliminado = true;
      }

      const rV1 = await fetch(
        `https://plex.tv/api/friends/${uid}?X-Plex-Token=${PLEX_TOKEN}`,
        {
          method: "DELETE",
          headers: PLEX_HEADERS
        }
      ).catch(() => null);

      if (rV1) {
        detallesBorrado.push(`friends_v1(${uid}): HTTP ${rV1.status}`);
        if (rV1.ok) viejoEliminado = true;
      }
    }

    if (userIdsEncontrados.size > 0 && !viejoEliminado) {
      return res.status(502).json({
        ok: false,
        error: `Plex encontró la cuenta (${emailBaseBuscado}) pero no dejó borrarla (${detallesBorrado.join(", ")})`
      });
    }

    // 5. Enviar invitación al nuevo correo en PLEX XALAPA 2 (o el primer servidor propio)
    let nuevoInvitado = false;
    let errorInvitacion = null;
    const servidorInvitar =
      servidoresPropios.find(s => String(s.name || "").toUpperCase().includes("XALAPA 2")) ||
      servidoresPropios[0];

    if (enviarInvitacion && emailNuevo && servidorInvitar) {
      try {
        const resInv = await fetch(`https://plex.tv/api/v2/shared_servers?X-Plex-Token=${PLEX_TOKEN}`, {
          method: "POST",
          headers: {
            ...PLEX_HEADERS,
            "Content-Type": "application/json",
            Accept: "application/json"
          },
          body: JSON.stringify({
            machineIdentifier: servidorInvitar.clientIdentifier,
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
