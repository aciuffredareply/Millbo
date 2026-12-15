sap.ui.require([
    "sap/ui/core/ComponentContainer",
    "productionManagement/util/UserLanguage"
], function (ComponentContainer, UserLanguage) {
    // lingua dell'utente S/4 prima di creare il componente (i18n caricato nella lingua giusta)
    UserLanguage.apply().then(function () {
        new ComponentContainer({
            name: "productionManagement",
            settings: { id: "productionManagement" },
            async: true,
            height: "100%"
        }).placeAt("content");
    });
});
