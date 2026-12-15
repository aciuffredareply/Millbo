sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/json/JSONModel",
    "sap/m/MessageToast",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/ui/model/Sorter",
    "productionManagement/util/SessionExpiredHandler",
    "productionManagement/util/UserLanguage",
    "productionManagement/util/UserWorkcenters"
], function (Controller, JSONModel, MessageToast, Filter, FilterOperator, Sorter, SessionExpiredHandler, UserLanguage, UserWorkcenters) {
    "use strict";

    var PRODUCTION_ORDER_WITH_OPERATIONS_URL = "sap/opu/odata/sap/API_PRODUCTION_ORDER_2_SRV/A_ProductionOrder_2";
    var PRODUCT_DESCRIPTION_URL = "sap/opu/odata/sap/API_PRODUCT_SRV/A_ProductDescription";
    var MATERIAL_DOCUMENT_ITEM_URL = "sap/opu/odata/sap/API_MATERIAL_DOCUMENT_SRV/A_MaterialDocumentItem";
    // Numero di ordini per ogni richiesta dei material document item, per non superare la lunghezza massima dell'URL.
    var PACKED_QUANTITY_ORDERS_PER_REQUEST = 40;
    var EXCLUDED_ORDER_TYPE = "ZP01";
    // Ordini della lista: niente ZP01, chiusi (I0046) o tecnicamente completati (I0045).
    // I due flag di stato valgono "X" o "".
    var OPEN_ORDERS_FILTER = "ManufacturingOrderType ne '" + EXCLUDED_ORDER_TYPE + "'"
        + " and OrderIsClosed eq '' and OrderIsTechnicallyCompleted eq ''";
    var FILTER_INPUT_IDS =["filterProductionOrder", "filterProductionOrderType", "filterProductionPlant", "filterMaterial"];

    // Testi dall'i18n del componente (inglese di default, italiano se la lingua del
    // browser/utente è l'italiano); impostato in onInit.
    var oI18nBundle;

    function getText(sKey, aArgs) {
        return oI18nBundle ? oI18nBundle.getText(sKey, aArgs) : sKey;
    }

    function escapeODataStringValue(sValue) {
        return sValue.replace(/'/g, "''");
    }

    // Confronto per il sorting delle colonne di testo: senza distinzione maiuscole/minuscole
    // e con i numeri contenuti nel testo confrontati come numeri (es. "1000084" < "1000110").
    function compareText(sA, sB) {
        return String(sA || "").localeCompare(String(sB || ""), undefined, { numeric: true, sensitivity: "base" });
    }

    function compareNumber(vA, vB) {
        var fA = parseFloat(vA);
        var fB = parseFloat(vB);
        return (isNaN(fA) ? -Infinity : fA) - (isNaN(fB) ? -Infinity : fB);
    }

    return Controller.extend("productionManagement.controller.Main", {
        onInit: function () {
            var oComponent = this.getOwnerComponent();
            oI18nBundle = oComponent.getModel("i18n").getResourceBundle();

            // countLoading: true finché non si sa quali ordini nascondere (completamente imballati);
            // nel frattempo il conteggio cambierebbe più volte, quindi non viene mostrato.
            this.getView().setModel(new JSONModel({ count: 0, countLoading: true }), "ui");
            // Righe della tabella: gli stessi ordini letti in _fetchWorkcenters, senza una seconda chiamata.
            this.getView().setModel(new JSONModel({ items: [] }), "orders");
            this.getView().setModel(new JSONModel({ map: {} }), "workcenters");
            this.getView().setModel(new JSONModel({ map: {} }), "productDescriptions");
            // Colonna e direzione del sorting corrente (freccia ▲/▼ nell'header della colonna).
            this.getView().setModel(new JSONModel({ key: "", descending: false }), "sort");
            this._oRequestedMaterials = {};
            this._oFullyPackedOrders = {};
            // Workcenter visibili all'utente (business role S/4 ZBR_PM_WC_*); null = nessuna restrizione.
            this._oAllowedWorkcenters = null;

            oComponent.getModel("productionOrder").attachRequestFailed(function (oEvent) {
                var sStatusCode = String(oEvent.getParameter("statusCode") || "");
                if (sStatusCode === "401") {
                    SessionExpiredHandler.handleUnauthorized();
                    return;
                }
                if (SessionExpiredHandler.isSessionExpired()) {
                    return;
                }
                var sMessage = oEvent.getParameter("message") || getText("mainErrorLoadingOrders");
                MessageToast.show(sMessage);
            });

            // Anche al ritorno dal dettaglio: un ordine appena completato deve sparire dalla lista.
            oComponent.getRouter().getRoute("main").attachPatternMatched(this._fetchWorkcenters, this);
        },

        _fetchWorkcenters: function () {
            var that = this;
            var oWorkcenterModel = this.getView().getModel("workcenters");
            var oUiModel = this.getView().getModel("ui");
            oUiModel.setProperty("/countLoading", true);
            var sUrl = PRODUCTION_ORDER_WITH_OPERATIONS_URL
                + "?$filter=" + encodeURIComponent(OPEN_ORDERS_FILTER)
                + "&$expand=to_ProductionOrderOperation";

            var pOrders = fetch(sUrl, { headers: { Accept: "application/json" } }).then(function (oResponse) {
                if (!oResponse.ok) {
                    if (oResponse.status === 401) {
                        SessionExpiredHandler.handleUnauthorized();
                    }
                    throw new Error(oResponse.status + " " + oResponse.statusText);
                }
                return oResponse.json();
            });

            Promise.all([pOrders, UserWorkcenters.getAllowedWorkcenters()]).then(function (aValues) {
                var oData = aValues[0];
                var aAllowedWorkcenters = aValues[1];
                that._oAllowedWorkcenters = aAllowedWorkcenters ? aAllowedWorkcenters.reduce(function (oAcc, sWorkcenter) {
                    oAcc[sWorkcenter] = true;
                    return oAcc;
                }, {}) : null;

                var aResults = (oData.d && oData.d.results) || oData.value || [];
                var oMap = aResults.reduce(function (oAcc, oEntry) {
                    var aOperations = (oEntry.to_ProductionOrderOperation && oEntry.to_ProductionOrderOperation.results) || oEntry.to_ProductionOrderOperation || [];
                    if (aOperations.length > 0) {
                        oAcc[oEntry.ManufacturingOrder] = aOperations[0].WorkCenter;
                    }
                    return oAcc;
                }, {});
                oWorkcenterModel.setProperty("/map", oMap);
                that.getView().getModel("orders").setProperty("/items", aResults);
                that._reapplySortIfUsing("workcenter");

                // Le quantita' imballate servono solo per gli ordini che l'utente puo' vedere.
                that._fetchFullyPackedOrders(aResults.filter(function (oEntry) {
                    return that._isWorkcenterAllowed(oMap[oEntry.ManufacturingOrder]);
                }));
            }).catch(function (oError) {
                oUiModel.setProperty("/countLoading", false);
                if (!SessionExpiredHandler.isSessionExpired()) {
                    MessageToast.show(oError.message || getText("mainErrorLoadingWorkcenters"));
                }
            });
        },

        // Senza business role ZBR_PM_WC_* tutti gli ordini sono visibili; con i ruoli solo quelli
        // dei workcenter assegnati (confronto senza distinzione maiuscole/minuscole).
        _isWorkcenterAllowed: function (sWorkcenter) {
            if (!this._oAllowedWorkcenters) {
                return true;
            }
            return !!this._oAllowedWorkcenters[String(sWorkcenter || "").trim().toUpperCase()];
        },

        // Stesso calcolo della Unpacked Qty del dettaglio: quantita' dell'ordine meno la somma
        // dei material document item con lo stesso Material dell'ordine.
        _fetchFullyPackedOrders: function (aOrders) {
            var that = this;
            var aRequests = [];
            for (var i = 0; i < aOrders.length; i += PACKED_QUANTITY_ORDERS_PER_REQUEST) {
                aRequests.push(this._fetchMaterialDocumentItems(aOrders.slice(i, i + PACKED_QUANTITY_ORDERS_PER_REQUEST)));
            }

            Promise.all(aRequests).then(function (aRequestResults) {
                var oMaterialByOrder = {};
                aOrders.forEach(function (oOrder) {
                    oMaterialByOrder[oOrder.ManufacturingOrder] = oOrder.Material;
                });

                var oPackedByOrder = {};
                aRequestResults.forEach(function (aItems) {
                    aItems.forEach(function (oItem) {
                        if (oItem.Material === oMaterialByOrder[oItem.ManufacturingOrder]) {
                            oPackedByOrder[oItem.ManufacturingOrder] = (oPackedByOrder[oItem.ManufacturingOrder] || 0) + (parseFloat(oItem.QuantityInEntryUnit) || 0);
                        }
                    });
                });

                that._oFullyPackedOrders = aOrders.reduce(function (oAcc, oOrder) {
                    var fTotal = parseFloat(oOrder.TotalQuantity) || 0;
                    var fPacked = oPackedByOrder[oOrder.ManufacturingOrder] || 0;
                    if (parseFloat((fTotal - fPacked).toFixed(3)) <= 0) {
                        oAcc[oOrder.ManufacturingOrder] = true;
                    }
                    return oAcc;
                }, {});
                that._applyFilters();
                that.getView().getModel("ui").setProperty("/countLoading", false);
            }).catch(function (oError) {
                // Senza le quantita' gli ordini restano visibili: nasconderli impedirebbe di lavorarli.
                // La restrizione per workcenter invece va applicata comunque.
                that._applyFilters();
                that.getView().getModel("ui").setProperty("/countLoading", false);
                if (!SessionExpiredHandler.isSessionExpired()) {
                    MessageToast.show(oError.message || getText("mainErrorLoadingPackedQuantities"));
                }
            });
        },

        _fetchMaterialDocumentItems: function (aOrders) {
            var sFilter = aOrders.map(function (oOrder) {
                return "ManufacturingOrder eq '" + escapeODataStringValue(oOrder.ManufacturingOrder) + "'";
            }).join(" or ");
            var sUrl = MATERIAL_DOCUMENT_ITEM_URL
                + "?$filter=" + encodeURIComponent(sFilter)
                + "&$select=ManufacturingOrder,Material,QuantityInEntryUnit";

            return fetch(sUrl, { headers: { Accept: "application/json" } }).then(function (oResponse) {
                if (!oResponse.ok) {
                    if (oResponse.status === 401) {
                        SessionExpiredHandler.handleUnauthorized();
                    }
                    throw new Error(oResponse.status + " " + oResponse.statusText);
                }
                return oResponse.json();
            }).then(function (oData) {
                return (oData.d && oData.d.results) || oData.value || [];
            });
        },

        formatWorkcenter: function (sManufacturingOrder, oWorkcenterMap) {
            if (!sManufacturingOrder || !oWorkcenterMap) {
                return "";
            }
            return oWorkcenterMap[sManufacturingOrder] || "";
        },

        formatDescription: function (sMaterial, oDescriptionMap) {
            if (!sMaterial || !oDescriptionMap) {
                return "";
            }
            return oDescriptionMap[sMaterial] || "";
        },

        onTableUpdateFinished: function (oEvent) {
            var iTotal = oEvent.getParameter("total");
            var iCount = (iTotal !== undefined && iTotal !== null) ? iTotal : oEvent.getParameter("actualLength") || 0;
            this.getView().getModel("ui").setProperty("/count", iCount);

            this._fetchMissingProductDescriptions();
        },

        _fetchMissingProductDescriptions: function () {
            var that = this;
            var aItems = this.byId("productionOrderTable").getItems();
            var aNewMaterials = aItems.reduce(function (aResult, oItem) {
                var sMaterial = oItem.getBindingContext("orders").getProperty("Material");
                if (sMaterial && !that._oRequestedMaterials[sMaterial]) {
                    that._oRequestedMaterials[sMaterial] = true;
                    aResult.push(sMaterial);
                }
                return aResult;
            }, []);

            if (aNewMaterials.length > 0) {
                this._fetchProductDescriptions(aNewMaterials);
            }
        },

        _fetchProductDescriptions: function (aMaterials) {
            var that = this;
            var oDescriptionModel = this.getView().getModel("productDescriptions");
            var sLanguage = UserLanguage.getIsoLanguage();
            var sProductFilter = aMaterials.map(function (sMaterial) {
                return "Product eq '" + escapeODataStringValue(sMaterial) + "'";
            }).join(" or ");
            var sFilter = "(" + sProductFilter + ") and Language eq '" + escapeODataStringValue(sLanguage) + "'";
            var sUrl = PRODUCT_DESCRIPTION_URL + "?$filter=" + encodeURIComponent(sFilter);

            fetch(sUrl, { headers: { Accept: "application/json" } }).then(function (oResponse) {
                if (!oResponse.ok) {
                    if (oResponse.status === 401) {
                        SessionExpiredHandler.handleUnauthorized();
                    }
                    throw new Error(oResponse.status + " " + oResponse.statusText);
                }
                return oResponse.json();
            }).then(function (oData) {
                var aResults = (oData.d && oData.d.results) || oData.value || [];
                var oMap = Object.assign({}, oDescriptionModel.getProperty("/map"));
                aResults.forEach(function (oEntry) {
                    oMap[oEntry.Product] = oEntry.ProductDescription;
                });
                oDescriptionModel.setProperty("/map", oMap);
                that._reapplySortIfUsing("description");
            }).catch(function (oError) {
                if (!SessionExpiredHandler.isSessionExpired()) {
                    MessageToast.show(oError.message || getText("mainErrorLoadingDescriptions"));
                }
            });
        },

        onItemPress: function (oEvent) {
            var oContext = oEvent.getSource().getBindingContext("orders");
            var sManufacturingOrder = oContext.getProperty("ManufacturingOrder");
            this.getOwnerComponent().getRouter().navTo("detail", {
                ManufacturingOrder: sManufacturingOrder
            });
        },

        // Click sull'header: primo click ascendente, click successivi sulla stessa colonna
        // invertono la direzione; un'altra colonna riparte da ascendente.
        onColumnHeaderPress: function (oEvent) {
            var oSortModel = this.getView().getModel("sort");
            var sKey = oEvent.getSource().data("sortKey");
            var bDescending = oSortModel.getProperty("/key") === sKey ? !oSortModel.getProperty("/descending") : false;
            oSortModel.setData({ key: sKey, descending: bDescending });
            this._applySort();
        },

        // Description e Production Line non sono campi dell'ordine ma arrivano da mappe
        // caricate a parte: quando una mappa si aggiorna, se si sta ordinando su quella
        // colonna si riordina.
        _reapplySortIfUsing: function (sKey) {
            if (this.getView().getModel("sort").getProperty("/key") === sKey) {
                this._applySort();
            }
        },

        _applySort: function () {
            var oView = this.getView();
            var sKey = oView.getModel("sort").getProperty("/key");
            var bDescending = oView.getModel("sort").getProperty("/descending");
            var oBinding = this.byId("productionOrderTable").getBinding("items");
            if (!sKey || !oBinding) {
                return;
            }

            var oSorter;
            if (sKey === "description") {
                oSorter = new Sorter("Material", bDescending, false, function (sMaterialA, sMaterialB) {
                    var oMap = oView.getModel("productDescriptions").getProperty("/map") || {};
                    return compareText(oMap[sMaterialA], oMap[sMaterialB]);
                });
            } else if (sKey === "workcenter") {
                oSorter = new Sorter("ManufacturingOrder", bDescending, false, function (sOrderA, sOrderB) {
                    var oMap = oView.getModel("workcenters").getProperty("/map") || {};
                    return compareText(oMap[sOrderA], oMap[sOrderB]);
                });
            } else if (sKey === "TotalQuantity") {
                oSorter = new Sorter(sKey, bDescending, false, compareNumber);
            } else {
                oSorter = new Sorter(sKey, bDescending, false, compareText);
            }
            oBinding.sort(oSorter);
        },

        onFilterChange: function () {
            clearTimeout(this._iFilterDebounceTimer);
            this._iFilterDebounceTimer = setTimeout(this._applyFilters.bind(this), 300);
        },

        _applyFilters: function () {
            var that = this;
            var aFilters = FILTER_INPUT_IDS.reduce(function (aResult, sId) {
                var oInput = that.byId(sId);
                var sValue = oInput.getValue();
                var sProperty = oInput.data("property");

                if (sValue) {
                    aResult.push(new Filter(sProperty, FilterOperator.Contains, sValue));
                }
                return aResult;
            }, []);

            // Come gli altri filtri (Contains), il confronto non distingue maiuscole/minuscole.
            var sWorkcenterValue = this.byId("filterWorkcenter").getValue().trim().toUpperCase();
            if (sWorkcenterValue) {
                var oWorkcenterMap = this.getView().getModel("workcenters").getProperty("/map");
                aFilters.push(new Filter({
                    path: "ManufacturingOrder",
                    test: function (sManufacturingOrder) {
                        var sWorkcenter = (oWorkcenterMap[sManufacturingOrder] || "").toUpperCase();
                        return sWorkcenter.indexOf(sWorkcenterValue) !== -1;
                    }
                }));
            }

            var oFullyPackedOrders = this._oFullyPackedOrders;
            var oAllWorkcentersMap = this.getView().getModel("workcenters").getProperty("/map");
            aFilters.push(new Filter({
                path: "ManufacturingOrder",
                test: function (sManufacturingOrder) {
                    return !oFullyPackedOrders[sManufacturingOrder]
                        && that._isWorkcenterAllowed(oAllWorkcentersMap[sManufacturingOrder]);
                }
            }));

            // Filtri sullo stesso path (es. Production Order, Production Line e ordini nascosti,
            // tutti su ManufacturingOrder) in un array semplice verrebbero messi in OR da UI5:
            // li si raggruppa esplicitamente in AND.
            this.byId("productionOrderTable").getBinding("items").filter(new Filter({ filters: aFilters, and: true }));
        }
    });
});
