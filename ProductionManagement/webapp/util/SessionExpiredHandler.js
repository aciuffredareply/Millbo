sap.ui.define([
    "sap/m/MessageBox",
    "sap/ui/model/resource/ResourceModel"
], function (MessageBox, ResourceModel) {
    "use strict";

    var bDialogShown = false;
    var oResourceBundle;

    function getResourceBundle() {
        if (!oResourceBundle) {
            oResourceBundle = new ResourceModel({
                bundleName: "productionManagement.i18n.i18n",
                supportedLocales: ["", "it"],
                fallbackLocale: ""
            }).getResourceBundle();
        }
        return oResourceBundle;
    }

    return {
        /**
         * true se il popup di sessione scaduta è già stato mostrato: i chiamanti lo usano per non
         * mostrare in più il loro messaggio di errore (es. "Unexpected token '<'...").
         */
        isSessionExpired: function () {
            return bDialogShown;
        },

        /**
         * Shows a single blocking dialog when a request fails with 401 (session expired/not authenticated),
         * then reloads the page so the user can re-authenticate. Guards against multiple concurrent
         * fetch failures opening several overlapping dialogs.
         */
        handleUnauthorized: function () {
            if (bDialogShown) {
                return;
            }
            bDialogShown = true;

            var oBundle = getResourceBundle();
            MessageBox.error(oBundle.getText("sessionExpiredMessage"), {
                title: oBundle.getText("sessionExpiredTitle"),
                actions: [MessageBox.Action.OK],
                onClose: function () {
                    window.location.reload();
                }
            });
        }
    };
});
