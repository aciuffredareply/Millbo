sap.ui.define([
    "sap/base/i18n/Localization"
], function (Localization) {
    "use strict";

    // L'app deve essere nella lingua scelta dall'utente in S/4HANA Cloud (Settings >
    // Language and Region), non in quella del browser. Il tile del launchpad apre l'app con
    // un URL statico, quindi la lingua si chiede a S/4: la route "s4user/" dell'approuter va
    // sulla destination in principal propagation (utente S/4 reale, senza Accept-Language del
    // browser) e il Gateway riporta la lingua della sessione nell'header Content-Language.
    var LANGUAGE_PROBE_URL = "s4user/sap/opu/odata/sap/API_PRODUCT_SRV/A_Product?$top=0&$select=Product&$format=json";
    var LANGUAGE_PROBE_TIMEOUT_MS = 5000;

    // Parametri URL con cui UI5 imposta già la lingua da solo: se presenti hanno la precedenza.
    var URL_LANGUAGE_PARAMETERS = ["sap-language", "sap-ui-language", "sap-locale", "sap-ui-locale"];

    function hasLanguageInUrl() {
        var oParams = new URLSearchParams(window.location.search);
        return URL_LANGUAGE_PARAMETERS.some(function (sName) {
            return oParams.has(sName);
        });
    }

    function fetchS4Language() {
        var oController = window.AbortController ? new AbortController() : null;
        var iTimeout = oController ? setTimeout(function () { oController.abort(); }, LANGUAGE_PROBE_TIMEOUT_MS) : null;

        return fetch(LANGUAGE_PROBE_URL, {
            headers: { Accept: "application/json" },
            signal: oController ? oController.signal : undefined
        }).then(function (oResponse) {
            var sContentType = oResponse.headers.get("content-type") || "";
            // una pagina HTML (redirect al login) non è una risposta del Gateway
            if (!oResponse.ok || sContentType.indexOf("text/html") !== -1) {
                return "";
            }
            return (oResponse.headers.get("content-language") || "").trim();
        }).finally(function () {
            clearTimeout(iTimeout);
        });
    }

    return {
        /**
         * Imposta la lingua dell'app su quella dell'utente S/4. Va chiamato prima di creare il
         * Component, così i ResourceBundle i18n vengono caricati già nella lingua giusta.
         * Si risolve sempre: se S/4 non risponde resta la lingua del browser.
         */
        apply: function () {
            if (hasLanguageInUrl()) {
                return Promise.resolve();
            }
            return fetchS4Language().then(function (sLanguage) {
                if (sLanguage) {
                    Localization.setLanguage(sLanguage);
                }
            }).catch(function () {});
        },

        /**
         * Lingua dell'app come codice ISO a due lettere (es. "en-GB" -> "EN"), come il campo
         * Language delle API OData. Il codice SAP di getSAPLogonLanguage() per alcune varianti
         * non coincide (inglese britannico = "6N") e non troverebbe le descrizioni in "EN".
         */
        getIsoLanguage: function () {
            return Localization.getLanguage().split(/[-_]/)[0].toUpperCase();
        }
    };
});
