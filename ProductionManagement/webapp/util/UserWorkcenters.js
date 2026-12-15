sap.ui.define([], function () {
    "use strict";

    // Endpoint dell'approuter (approuter/start.js): legge i business role S/4 dell'utente loggato
    // e restituisce i workcenter dei ruoli ZBR_PM_WC_<workcenter>.
    var USER_WORKCENTERS_URL = "my-workcenters";

    var pAllowedWorkcenters;

    return {
        /**
         * Workcenter visibili all'utente, in maiuscolo. Si risolve con null se l'utente non ha
         * ruoli ZBR_PM_WC_* (vede tutto) o se l'endpoint non risponde (es. in locale con
         * "ui5 serve", senza approuter).
         */
        getAllowedWorkcenters: function () {
            if (!pAllowedWorkcenters) {
                pAllowedWorkcenters = fetch(USER_WORKCENTERS_URL, {
                    credentials: "same-origin",
                    cache: "no-store",
                    headers: { Accept: "application/json" }
                }).then(function (oResponse) {
                    var sContentType = oResponse.headers.get("content-type") || "";
                    if (!oResponse.ok || sContentType.indexOf("application/json") === -1) {
                        return null;
                    }
                    return oResponse.json().then(function (oData) {
                        var aWorkcenters = (oData.workcenters || []).map(function (sWorkcenter) {
                            return String(sWorkcenter).trim().toUpperCase();
                        }).filter(Boolean);
                        return aWorkcenters.length > 0 ? aWorkcenters : null;
                    });
                }).catch(function () {
                    return null;
                });
            }
            return pAllowedWorkcenters;
        }
    };
});
