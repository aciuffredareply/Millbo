sap.ui.define([
    "sap/ui/core/UIComponent",
    "sap/ui/Device",
    "productionManagement/util/SessionExpiredHandler"
], function (UIComponent, Device, SessionExpiredHandler) {
    "use strict";

    var bFetchPatched = false;

    // Quando la sessione XSUAA scade, l'approuter non risponde con un vero 401 alle chiamate
    // fetch(): reindirizza silenziosamente alla pagina di login OAuth restituendo HTML con
    // status 200 OK. Il codice chiamante, aspettandosi JSON, va in crash su oResponse.json()
    // con un errore poco chiaro. Intercettiamo qui, una sola volta per tutta l'app, per
    // riconoscere questo pattern su tutte le chiamate verso il backend SAP e avvisare l'utente.
    function patchFetchForSessionExpiry() {
        if (bFetchPatched || !window.fetch) {
            return;
        }
        bFetchPatched = true;

        var fnOriginalFetch = window.fetch;
        window.fetch = function (vResource, oOptions) {
            return fnOriginalFetch.call(window, vResource, oOptions).then(function (oResponse) {
                var sUrl = typeof vResource === "string" ? vResource : (vResource && vResource.url) || "";
                var bIsBackendCall = sUrl.indexOf("sap/opu/odata") !== -1;

                if (bIsBackendCall) {
                    var sContentType = oResponse.headers.get("content-type") || "";
                    var bLooksLikeLoginRedirect = oResponse.ok && sContentType.indexOf("text/html") !== -1;

                    if (oResponse.status === 401 || bLooksLikeLoginRedirect) {
                        SessionExpiredHandler.handleUnauthorized();
                    }
                }

                return oResponse;
            });
        };
    }

    return UIComponent.extend("productionManagement.Component", {
        metadata: {
            manifest: "json"
        },

        init: function () {
            UIComponent.prototype.init.apply(this, arguments);
            patchFetchForSessionExpiry();
            this.getRouter().initialize();
            if (window.sap && sap.ushell && sap.ushell.Container) {
                sap.ushell.Container.getServiceAsync("AppLifeCycle")
                    .then(function (oService) { oService.notifyLoadFinished(); })
                    .catch(function () {});
            }
        }
    });
});
