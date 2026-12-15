sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/model/json/JSONModel",
    "sap/m/MessageToast",
    "sap/m/MessageBox",
    "sap/ui/core/format/DateFormat",
    "productionManagement/util/SessionExpiredHandler",
    "productionManagement/util/UserLanguage"
], function (Controller, JSONModel, MessageToast, MessageBox, DateFormat, SessionExpiredHandler, UserLanguage) {
    "use strict";

    var STORAGE_BIN_ASSIGNMENT_SERVICE_URL = "sap/opu/odata4/sap/yy1_api_yy1_r_storage_bin/srvd_a2x/sap/yy1_api_yy1_r_storage_bin/0001/YY1_R_STORAGE_BIN";
    var PRODUCT_SERVICE_URL = "sap/opu/odata/sap/API_PRODUCT_SRV/A_Product";
    var PRODUCT_DESCRIPTION_URL = "sap/opu/odata/sap/API_PRODUCT_SRV/A_ProductDescription";
    var PRODUCTION_ORDER_SERVICE_URL = "sap/opu/odata/sap/API_PRODUCTION_ORDER_2_SRV/A_ProductionOrder_2";
    var MATERIAL_DOCUMENT_SERVICE_ROOT_URL = "sap/opu/odata/sap/API_MATERIAL_DOCUMENT_SRV/";
    var MATERIAL_DOCUMENT_ITEM_SERVICE_URL = MATERIAL_DOCUMENT_SERVICE_ROOT_URL + "A_MaterialDocumentItem";
    var MATERIAL_DOCUMENT_HEADER_SERVICE_URL = MATERIAL_DOCUMENT_SERVICE_ROOT_URL + "A_MaterialDocumentHeader";
    var WHSE_INBOUND_DELIVERY_HEAD_SERVICE_URL = "sap/opu/odata4/sap/api_whse_inb_delivery_2/srvd_a2x/sap/warehouseinbounddelivery/0001/WhseInboundDeliveryHead";
    var POST_GOODS_RECEIPT_ACTION = "SAP__self.PostGoodsReceipt";
    var WAREHOUSE_TASK_SERVICE_URL = "sap/opu/odata4/sap/api_warehouse_order_task_2/srvd_a2x/sap/warehouseorder/0001/WarehouseTask";
    var CONFIRM_WAREHOUSE_TASK_ACTION = "SAP__self.ConfirmWarehouseTaskExact";
    var WHSE_PHYSICAL_STOCK_PRODUCTS_SERVICE_URL = "sap/opu/odata4/sap/api_whse_physstockprod/srvd_a2x/sap/whsephysicalstockproducts/0001/WarehousePhysicalStockProducts";
    var HANDLING_UNIT_SERVICE_URL = "sap/opu/odata4/sap/api_handlingunit/srvd_a2x/sap/handlingunit/0001/HandlingUnit";
    var BATCH_SERVICE_URL = "sap/opu/odata/sap/API_BATCH_SRV/Batch";
    var PACKING_INSTRUCTION_HEADER_SERVICE_URL = "sap/opu/odata/sap/API_PACKINGINSTRUCTION/PackingInstructionHeader";
    // Unità di riserva del materiale di imballaggio se A_Product non restituisce BaseUnit.
    var PACKING_INSTRUCTION_PACKAGING_UNIT = "PC";
    var DELIVERY_CREATED_MESSAGE_CODE = "L9/514";
    var LOOKUP_MAX_ATTEMPTS = 20;
    var LOOKUP_RETRY_DELAY_MS = 1000;
    var TRANSFER_WAREHOUSE_PROCESS_TYPE = "S999";
    var PACK_DISCRETE_MFG_AUTOMATICALLY_ACTION = "SAP__self.PackDiscreteMfgAutomatically";
    var POST_DISCRETE_MFG_GOODS_RECEIPT_ACTION = "SAP__self.PostDiscreteMfgGoodsReceipt";
    var PRODUCTION_ORDER_ITEM_SERVICE_URL ="sap/opu/odata/sap/API_PRODUCTION_ORDER_2_SRV/A_ProductionOrderItem_2";
    // Flusso di creazione pallet: false = flusso attuale (_runCreatePalletFlow), true = nuovo
    // flusso (_runCreatePalletFlowNew).
    var USE_NEW_PALLET_FLOW = true;
    // Retry di PostDiscreteMfgGoodsReceipt su timeout del gateway (502/503/504).
    var GOODS_RECEIPT_MAX_ATTEMPTS = 10;
    var GOODS_RECEIPT_RETRY_DELAY_MS = 5000;
    // Età minima di un'HU senza entrata merci per considerarla orfana ed eliminarla.
    var ORPHAN_HANDLING_UNIT_MIN_AGE_MS = 5 * 60 * 1000;
    // Testi dall'i18n del componente (inglese di default, italiano se la lingua del
    // browser/utente è l'italiano); impostato in onInit.
    var oI18nBundle;

    function getText(sKey, aArgs) {
        return oI18nBundle ? oI18nBundle.getText(sKey, aArgs) : sKey;
    }

    function isGatewayTimeout(iStatus) {
        return iStatus === 502 || iStatus === 503 || iStatus === 504;
    }

    function delay(iMs) {
        return new Promise(function (resolve) {
            setTimeout(resolve, iMs);
        });
    }

    function isLineeItemComplete(oItem) {
        return !!oItem.PackagingMaterial
            && oItem.QuantityAU !== "" && oItem.QuantityAU !== null && oItem.QuantityAU !== undefined
            && !!oItem.MaterialExpiryDate;
    }

    function getTomorrowDate() {
        var oDate = new Date();
        oDate.setDate(oDate.getDate() + 1);
        return oDate;
    }

    function buildWhseInboundDeliveryHeadKey(sDeliveryNumber) {
        var sEscapedDelivery = sDeliveryNumber.replace(/'/g, "''");
        return "(EWMInboundDelivery='" + sEscapedDelivery + "')";
    }

    function buildWhseInboundDeliveryHeadPositionalKey(sDeliveryNumber) {
        var sEscapedDelivery = sDeliveryNumber.replace(/'/g, "''");
        return "('" + sEscapedDelivery + "')";
    }

    function buildWarehouseTaskKey(sPlant, sWarehouseTask, sWarehouseTaskItem) {
        var sEscapedPlant = sPlant.replace(/'/g, "''");
        var sEscapedTask = sWarehouseTask.replace(/'/g, "''");
        var sEscapedItem = sWarehouseTaskItem.replace(/'/g, "''");
        return "(EWMWarehouse='" + sEscapedPlant + "',WarehouseTask='" + sEscapedTask + "',WarehouseTaskItem='" + sEscapedItem + "')";
    }

    function buildBatchKey(sMaterial, sBatch) {
        var sEscapedMaterial = encodeURIComponent(sMaterial.replace(/'/g, "''"));
        var sEscapedBatch = encodeURIComponent(sBatch.replace(/'/g, "''"));
        return "(Material='" + sEscapedMaterial + "',BatchIdentifyingPlant='',Batch='" + sEscapedBatch + "')";
    }

    function extractHandlingUnitSscc(oHandlingUnit) {
        if (!oHandlingUnit) {
            return "";
        }
        var aCandidateFields = ["HandlingUnitExternalID", "SSCC", "HandlingUnit"];
        for (var i = 0; i < aCandidateFields.length; i++) {
            if (oHandlingUnit[aCandidateFields[i]]) {
                return String(oHandlingUnit[aCandidateFields[i]]);
            }
        }
        return "";
    }

    function toODataDateTimeString(oDate) {
        var sYear = oDate.getFullYear();
        var sMonth = ("0" + (oDate.getMonth() + 1)).slice(-2);
        var sDay = ("0" + oDate.getDate()).slice(-2);
        return sYear + "-" + sMonth + "-" + sDay + "T00:00:00";
    }

    // OData V2 Edm.DateTime is read as UTC: local midnight would be saved as the previous day
    function toODataV2DateLiteral(oDate) {
        return "/Date(" + Date.UTC(oDate.getFullYear(), oDate.getMonth(), oDate.getDate()) + ")/";
    }

    function extractMessageV1ByCode(sSapMessageHeader, sCode) {
        if (!sSapMessageHeader) {
            return "";
        }

        var oSapMessage;
        try {
            oSapMessage = JSON.parse(sSapMessageHeader);
        } catch (oError) {
            return "";
        }

        var aMessages = [oSapMessage].concat(oSapMessage.details || []);
        var oTargetMessage = aMessages.filter(function (oMessage) {
            return oMessage.code === sCode;
        })[0];

        if (!oTargetMessage) {
            return "";
        }

        var oMatch = /MESSAGE_V1='([^']*)'/.exec(oTargetMessage.longtext_url || "");
        return oMatch ? oMatch[1] : "";
    }

    function extractODataErrorMessage(oResponse) {
        return oResponse.json().then(function (oErrorBody) {
            var oMessage = oErrorBody && oErrorBody.error && oErrorBody.error.message;
            var sValue = oMessage && (typeof oMessage === "string" ? oMessage : oMessage.value);
            return sValue || (oResponse.status + " " + oResponse.statusText);
        }).catch(function () {
            return oResponse.status + " " + oResponse.statusText;
        });
    }

    function buildHttpError(oResponse) {
        if (oResponse.status === 401) {
            SessionExpiredHandler.handleUnauthorized();
        }
        return extractODataErrorMessage(oResponse).then(function (sMessage) {
            return new Error(sMessage);
        });
    }

    function fetchCsrfToken(sUrl) {
        return fetch(sUrl, {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
            headers: { "X-CSRF-Token": "Fetch", Accept: "application/json" }
        }).then(function (oResponse) {
            if (!oResponse.ok) {
                return buildHttpError(oResponse).then(function (oError) {
                    throw oError;
                });
            }
            return oResponse.headers.get("x-csrf-token");
        });
    }

    return Controller.extend("productionManagement.controller.Detail", {
        onInit: function () {
            oI18nBundle = this.getOwnerComponent().getModel("i18n").getResourceBundle();
            var oRouter = this.getOwnerComponent().getRouter();
            oRouter.getRoute("detail").attachPatternMatched(this._onRouteMatched, this);

            this.getView().setModel(new JSONModel({ EWMStorageBin: "", EWMStorageType: "" }), "storageBinDetails");
            this.getView().setModel(new JSONModel({ WorkCenter: "" }), "productionLine");
            this.getView().setModel(new JSONModel({ Text: "" }), "materialDescription");
            this.getView().setModel(new JSONModel({ items: [this._createEmptyLineeRow()] }), "lineeItems");
            this.getView().setModel(new JSONModel({ PackedQtyAUoM: "0.000", UnpackedQtyAUoM: "0.000", PalletCount: 0 }), "packingSummary");
            this.getView().setModel(new JSONModel({ Batch: "" }), "productionOrderItem");
            this.getView().setModel(new JSONModel({ items: [], query: "" }), "productList");
            this.getView().setModel(new JSONModel({ QuantityAU: "", Unit: "", UnitOptions: [] }), "lastPalletDialog");
            this.getView().setModel(new JSONModel({ tableEditable: true, isConfirmEnabled: false }), "uiState");
            this.getView().setModel(new JSONModel({ Message: "", HandlingUnitLine: "" }), "palletCreatedDialog");

        },

        _onRouteMatched: function (oEvent) {
            var sManufacturingOrder = oEvent.getParameter("arguments").ManufacturingOrder;

            this.getView().getModel("lineeItems").setProperty("/items", [this._createEmptyLineeRow()]);
            this.getView().getModel("packingSummary").setData({ PackedQtyAUoM: "0.000", UnpackedQtyAUoM: "0.000", PalletCount: 0 });
            this.getView().getModel("productionOrderItem").setData({ Batch: "" });
            this.getView().getModel("uiState").setData({ tableEditable: true, isConfirmEnabled: false, postingDate: new Date() });
            this.getView().getModel("storageBinDetails").setData({ EWMStorageBin: "", EWMStorageType: "" });
            this.getView().getModel("materialDescription").setData({ Text: "" });
            this._sCurrentManufacturingOrder = sManufacturingOrder;
            // Si apre sempre sul tab Items, anche rientrando nella pagina da un altro ordine.
            this.byId("detailPage").setSelectedSection(this.byId("lineeSection"));

            this.getView().bindElement({
                model: "productionOrder",
                path: "/A_ProductionOrder_2('" + sManufacturingOrder + "')"
            });

            this._fetchProductionLine(sManufacturingOrder);
        },

        _fetchProductionLine: function (sManufacturingOrder) {
            var that = this;
            var oProductionLineModel = this.getView().getModel("productionLine");

            if (!sManufacturingOrder) {
                oProductionLineModel.setData({ WorkCenter: "" });
                this._fetchPackingSummary(sManufacturingOrder, 0);
                return;
            }

            var sEscapedValue = sManufacturingOrder.replace(/'/g, "''");
            var sUrl = PRODUCTION_ORDER_SERVICE_URL
                + "('" + sEscapedValue + "')"
                + "?$expand=to_ProductionOrderOperation,to_ProductionOrderItem";

            fetch(sUrl, { headers: { Accept: "application/json" } }).then(function (oResponse) {
                if (!oResponse.ok) {
                    throw new Error(oResponse.status + " " + oResponse.statusText);
                }
                return oResponse.json();
            }).then(function (oData) {
                var oEntry = oData.d || oData;
                var aOperations = (oEntry.to_ProductionOrderOperation && oEntry.to_ProductionOrderOperation.results) || oEntry.to_ProductionOrderOperation || [];
                var sWorkCenter = aOperations.length > 0 ? aOperations[0].WorkCenter : "";
                oProductionLineModel.setData({ WorkCenter: sWorkCenter });
                // Batch dell'ordine (titolo "Ordine / Batch"): è già sulla posizione dell'ordine,
                // quindi è disponibile anche prima del primo pallet.
                var aItems = (oEntry.to_ProductionOrderItem && oEntry.to_ProductionOrderItem.results) || oEntry.to_ProductionOrderItem || [];
                if (that._sCurrentManufacturingOrder === sManufacturingOrder) {
                    that.getView().getModel("productionOrderItem").setData({ Batch: aItems.length > 0 ? aItems[0].Batch || "" : "" });
                }
                that._applyDefaultUnitToNewRows(oEntry.ProductionUnit || "");
                that._fetchPackingSummary(sManufacturingOrder, parseFloat(oEntry.TotalQuantity) || 0, oEntry.Material || "");
                that._fetchStorageBinAssignment(sManufacturingOrder, oEntry.Plant || "", sWorkCenter);
                that._fetchMaterialDescription(oEntry.Material).then(function (sDescription) {
                    if (that._sCurrentManufacturingOrder === sManufacturingOrder) {
                        that.getView().getModel("materialDescription").setProperty("/Text", sDescription);
                    }
                });
            }).catch(function (oError) {
                oProductionLineModel.setData({ WorkCenter: "" });
                if (!SessionExpiredHandler.isSessionExpired()) {
                    MessageToast.show(oError.message || getText("detailErrorLoadingProductionLine"));
                }
            });
        },

        // Storage Bin e Storage Type arrivano dal custom business object YY1_R_STORAGE_BIN
        // per la combinazione Plant + Workcenter dell'ordine.
        _fetchStorageBinAssignment: function (sManufacturingOrder, sPlant, sWorkCenter) {
            var that = this;
            var oStorageBinModel = this.getView().getModel("storageBinDetails");
            var sEscapedPlant = sPlant.replace(/'/g, "''");
            var sEscapedWorkCenter = sWorkCenter.replace(/'/g, "''");
            var sUrl = STORAGE_BIN_ASSIGNMENT_SERVICE_URL
                + "?$filter=" + encodeURIComponent("PLANT eq '" + sEscapedPlant + "' and WORKCENTER eq '" + sEscapedWorkCenter + "'")
                + "&$select=STORAGEBIN,STORAGETYPE";

            fetch(sUrl, { headers: { Accept: "application/json" } }).then(function (oResponse) {
                if (!oResponse.ok) {
                    throw new Error(oResponse.status + " " + oResponse.statusText);
                }
                return oResponse.json();
            }).then(function (oData) {
                // The user may have opened another order in the meantime: its bin must not be overwritten
                if (that._sCurrentManufacturingOrder !== sManufacturingOrder) {
                    return;
                }

                var oAssignment = (oData.value || [])[0];
                oStorageBinModel.setData({
                    EWMStorageBin: oAssignment ? oAssignment.STORAGEBIN : "",
                    EWMStorageType: oAssignment ? oAssignment.STORAGETYPE : ""
                });
                if (!oAssignment) {
                    MessageToast.show(getText("detailErrorStorageBinNotFound", [sPlant, sWorkCenter]));
                }
            }).catch(function (oError) {
                if (that._sCurrentManufacturingOrder !== sManufacturingOrder) {
                    return;
                }

                oStorageBinModel.setData({ EWMStorageBin: "", EWMStorageType: "" });
                if (!SessionExpiredHandler.isSessionExpired()) {
                    MessageToast.show(oError.message || getText("detailErrorLoadingStorageBin"));
                }
            });
        },

        // Packed Qty: somma di QuantityInEntryUnit dei material document item dell'ordine,
        // considerando solo quelli con lo stesso Material dell'ordine (esclusi ad es. i
        // prelievi di componenti, che portano anch'essi il ManufacturingOrder).
        _fetchPackingSummary: function (sManufacturingOrder, fTotalQuantity, sOrderMaterial) {
            var that = this;
            var oPackingSummaryModel = this.getView().getModel("packingSummary");

            if (!sManufacturingOrder) {
                oPackingSummaryModel.setData({ PackedQtyAUoM: "0.000", UnpackedQtyAUoM: "0.000", PalletCount: 0 });
                return;
            }

            var sFilter = "ManufacturingOrder eq '" + sManufacturingOrder.replace(/'/g, "''") + "'";
            if (sOrderMaterial) {
                sFilter += " and Material eq '" + sOrderMaterial.replace(/'/g, "''") + "'";
            }
            var sUrl = MATERIAL_DOCUMENT_ITEM_SERVICE_URL
                + "?$filter=" + encodeURIComponent(sFilter)
                + "&$select=QuantityInEntryUnit";

            fetch(sUrl, { headers: { Accept: "application/json" } }).then(function (oResponse) {
                if (!oResponse.ok) {
                    throw new Error(oResponse.status + " " + oResponse.statusText);
                }
                return oResponse.json();
            }).then(function (oData) {
                // The user may have opened another order in the meantime: its data must not be overwritten
                if (that._sCurrentManufacturingOrder !== sManufacturingOrder) {
                    return;
                }

                var aResults = (oData.d && oData.d.results) || oData.value || [];
                var fPacked = aResults.reduce(function (fSum, oEntry) {
                    return fSum + (parseFloat(oEntry.QuantityInEntryUnit) || 0);
                }, 0);
                oPackingSummaryModel.setData({
                    PackedQtyAUoM: fPacked.toFixed(3),
                    UnpackedQtyAUoM: (fTotalQuantity - fPacked).toFixed(3),
                    PalletCount: aResults.length
                });
            }).catch(function (oError) {
                if (!SessionExpiredHandler.isSessionExpired()) {
                    MessageToast.show(oError.message || getText("detailErrorLoadingPackingSummary"));
                }
            });
        },

        _applyDefaultUnitToNewRows: function (sUnit) {
            if (!sUnit) {
                return;
            }

            var oLineeModel = this.getView().getModel("lineeItems");
            var aItems = oLineeModel.getProperty("/items");
            aItems.forEach(function (oItem) {
                if (oItem.isNew && !oItem.Unit) {
                    oItem.Unit = sUnit;
                    oItem.UnitOptions = [{ key: sUnit, text: sUnit }];
                }
            });
            oLineeModel.setProperty("/items", aItems);
        },

        _createEmptyLineeRow: function () {
            return {
                isNew: true,
                PackagingMaterial: "",
                HuType: "",
                HuTypeDescription: "",
                QuantityAU: "",
                Unit: "",
                UnitOptions: [],
                MaterialExpiryDate: getTomorrowDate()
            };
        },

        onToggleLineeEdit: function () {
            var oUiStateModel = this.getView().getModel("uiState");
            var bTableEditable = oUiStateModel.getProperty("/tableEditable");

            if (bTableEditable && !this._isLineeItemsComplete()) {
                return;
            }

            oUiStateModel.setProperty("/tableEditable", !bTableEditable);
            this._updateConfirmButtonEnabled();
        },

        onLineePackagingMaterialLiveChange: function (oEvent) {
            this._setLineeFieldAndRefresh(oEvent, "PackagingMaterial");
        },

        onLineeQuantityLiveChange: function (oEvent) {
            this._setLineeFieldAndRefresh(oEvent, "QuantityAU");
        },

        onLineeMaterialExpiryDateChange: function (oEvent) {
            var oRowContext = oEvent.getSource().getBindingContext("lineeItems");
            if (!oRowContext) {
                return;
            }

            var oDate = oEvent.getSource().getDateValue();
            this.getView().getModel("lineeItems").setProperty(oRowContext.getPath() + "/MaterialExpiryDate", oDate);
            this._updateConfirmButtonEnabled();
        },

        _setLineeFieldAndRefresh: function (oEvent, sProperty) {
            var oRowContext = oEvent.getSource().getBindingContext("lineeItems");
            if (!oRowContext) {
                return;
            }

            var sValue = oEvent.getParameter("value");
            this.getView().getModel("lineeItems").setProperty(oRowContext.getPath() + "/" + sProperty, sValue);
            this._updateConfirmButtonEnabled();
        },

        _isLineeItemsComplete: function () {
            var aItems = this.getView().getModel("lineeItems").getProperty("/items");
            return aItems.length > 0 && aItems.every(isLineeItemComplete);
        },

        _updateConfirmButtonEnabled: function () {
            var oUiStateModel = this.getView().getModel("uiState");
            var bTableEditable = oUiStateModel.getProperty("/tableEditable");
            oUiStateModel.setProperty("/isConfirmEnabled", !bTableEditable || this._isLineeItemsComplete());
        },

        _isQuantityAboveUnpacked: function (vQuantity) {
            var fUnpacked = parseFloat(this.getView().getModel("packingSummary").getProperty("/UnpackedQtyAUoM"));
            return parseFloat(vQuantity) > fUnpacked;
        },

        onCreatePallet: function () {
            var oProductionOrderContext = this.getView().getBindingContext("productionOrder");
            if (!oProductionOrderContext) {
                return;
            }

            var aRows = this.getView().getModel("lineeItems").getProperty("/items");
            var oRow = aRows && aRows[0];
            if (!oRow) {
                return;
            }

            /* if (this._isQuantityAboveUnpacked(oRow.QuantityAU)) {
                MessageBox.error(this.getOwnerComponent().getModel("i18n").getResourceBundle().getText("detailQuantityAboveUnpackedError"));
                return;
            }*/

            var that = this;
            var oResourceBundle = this.getOwnerComponent().getModel("i18n").getResourceBundle();
            // Al posto di "pallet" si mostra la Descrizione tipo HU della riga (se vuota resta "pallet").
            var sMessage = oResourceBundle.getText("detailCreatePalletConfirmMessage", [oRow.QuantityAU, oRow.Unit, oRow.HuTypeDescription || oResourceBundle.getText("detailPalletLabel")]);
            var sYesAction = oResourceBundle.getText("detailYesButton");
            var sNoAction = oResourceBundle.getText("detailNoButton");

            MessageBox.confirm(sMessage, {
                title: oResourceBundle.getText("detailCreatePalletButton"),
                actions: [sYesAction, sNoAction],
                emphasizedAction: sYesAction,
                onClose: function (sAction) {
                    if (sAction !== sYesAction) {
                        return;
                    }

                    that._startCreatePalletFlow(oProductionOrderContext, {
                        packagingMaterial: oRow.PackagingMaterial,
                        quantityAU: oRow.QuantityAU,
                        unit: oRow.Unit,
                        materialExpiryDate: oRow.MaterialExpiryDate,
                        huTypeDescription: oRow.HuTypeDescription
                    });
                }
            });
        },

        _startCreatePalletFlow: function (oProductionOrderContext, oRowValues) {
            return USE_NEW_PALLET_FLOW
                ? this._runCreatePalletFlowNew(oProductionOrderContext, oRowValues)
                : this._runCreatePalletFlow(oProductionOrderContext, oRowValues);
        },

        // Nuovo flusso di creazione pallet (in costruzione, vedi USE_NEW_PALLET_FLOW). Stesso
        // contratto di _runCreatePalletFlow: risolve a flusso concluso; in caso di errore mostra
        // il MessageBox e rigetta.
        _runCreatePalletFlowNew: function (oProductionOrderContext, oRowValues) {
            var that = this;
            var sManufacturingOrder = oProductionOrderContext.getProperty("ManufacturingOrder");
            var sPlant = oProductionOrderContext.getProperty("Plant");
            var sMaterial = oProductionOrderContext.getProperty("Material");
            var sStorageLocation = oProductionOrderContext.getProperty("StorageLocation");
            var sStorageBin = this.getView().getModel("storageBinDetails").getProperty("/EWMStorageBin");
            var oResult = {};

            // Come nel flusso attuale: senza bin il flusso si fermerebbe dopo l'entrata merci
            if (!sStorageBin) {
                var oMissingBinError = new Error(getText("detailErrorStorageBinNotFound", [sPlant, this.getView().getModel("productionLine").getProperty("/WorkCenter")]));
                MessageBox.error(oMissingBinError.message);
                return Promise.reject(oMissingBinError);
            }

            var oView = this.getView();
            oView.setBusy(true);

            // 1. Batch dell'item dell'ordine; 2-3. ManufactureDate del batch = adesso.
            return this._fetchProductionOrderItemBatch(sManufacturingOrder).then(function (sBatch) {
                oResult.batch = sBatch;
                // Una sola PATCH con data di produzione e data di scadenza materiale.
                return that._updateBatchManufactureDate(sMaterial, sBatch, new Date(), oRowValues.materialExpiryDate);
            }).then(function () {
                // 3b. Packing instruction <materiale di imballaggio>_<materiale>: si cerca e, se
                // non esiste, si crea; il numero si passa all'imballo automatico.
                return that._ensurePackingInstruction(oRowValues.packagingMaterial, sMaterial,
                    oProductionOrderContext.getProperty("ProductionUnit") || oRowValues.unit);
            }).then(function (sPackingInstructionNumber) {
                oResult.packingInstructionNumber = sPackingInstructionNumber;
                // 4. Token CSRF del servizio HandlingUnit; 5. imballo automatico (crea l'HU);
                // 6. entrata merci dell'HU.
                return fetchCsrfToken(HANDLING_UNIT_SERVICE_URL);
            }).then(function (sCsrfToken) {
                // Prima si eliminano le HU orfane lasciate da tentativi precedenti, che occupano
                // la quantità imballabile dell'ordine; poi si imballa.
                return that._deleteOrphanHandlingUnits(sCsrfToken, sMaterial, oResult.batch).then(function () {
                    return that._packDiscreteMfgAutomatically(sCsrfToken, {
                        manufacturingOrder: sManufacturingOrder,
                        quantityAU: oRowValues.quantityAU,
                        unit: oRowValues.unit,
                        storageLocation: sStorageLocation,
                        batch: oResult.batch,
                        packingInstructionNumber: oResult.packingInstructionNumber
                    });
                }).then(function (oHandlingUnit) {
                    oResult.handlingUnit = oHandlingUnit;
                    return that._postDiscreteMfgGoodsReceipt(sCsrfToken, oHandlingUnit);
                });
            }).then(function () {
                // 7. Token CSRF del servizio WarehouseTask; 8. task S999 che porta l'HU nel bin
                // della linea; 9. conferma del task.
                return fetchCsrfToken(WAREHOUSE_TASK_SERVICE_URL);
            }).then(function (sCsrfToken) {
                return that._createHandlingUnitWarehouseTask(sCsrfToken, sPlant, oResult.handlingUnit.HandlingUnitExternalID, sStorageBin).then(function (oWarehouseTask) {
                    oResult.warehouseTask = oWarehouseTask.warehouseTask;
                    return that._confirmWarehouseTask(sCsrfToken, oWarehouseTask);
                });
            }).then(function () {
                // Documento materiale vuoto: PostDiscreteMfgGoodsReceipt non lo restituisce (per ora non si legge).
                that._showPalletCreatedDialog(sMaterial, "", oResult.warehouseTask, "", oResult.handlingUnit.HandlingUnitExternalID, oRowValues.huTypeDescription);
                that._refreshProductionOrder();
                that._fetchProductionLine(sManufacturingOrder);
                oView.setBusy(false);
                return oResult;
            }).catch(function (oError) {
                oView.setBusy(false);
                if (!SessionExpiredHandler.isSessionExpired()) {
                    MessageBox.error(oError.message || getText("detailErrorCreatingPallet"));
                }
                throw oError;
            });
        },

        // Crea l'HU dell'ordine di produzione e ci imballa la quantità; restituisce l'HU creata
        // (HandlingUnitExternalID e @odata.etag servono a PostDiscreteMfgGoodsReceipt).
        _packDiscreteMfgAutomatically: function (sCsrfToken, oParams) {
            return fetch(HANDLING_UNIT_SERVICE_URL + "/" + PACK_DISCRETE_MFG_AUTOMATICALLY_ACTION, {
                method: "POST",
                credentials: "same-origin",
                cache: "no-store",
                headers: {
                    "Content-Type": "application/json",
                    Accept: "application/json",
                    "X-CSRF-Token": sCsrfToken
                },
                body: JSON.stringify({
                    ProductionOrder: oParams.manufacturingOrder,
                    Quantity: Number(oParams.quantityAU),
                    UnitOfMeasure: oParams.unit,
                    StorageLocation: oParams.storageLocation,
                    Batch: oParams.batch,
                    PackingInstructionNumber: oParams.packingInstructionNumber
                })
            }).then(function (oResponse) {
                if (!oResponse.ok) {
                    return buildHttpError(oResponse).then(function (oError) {
                        throw oError;
                    });
                }
                return oResponse.json();
            }).then(function (oData) {
                var oHandlingUnit = (oData.value || [])[0];
                if (!oHandlingUnit || !oHandlingUnit.HandlingUnitExternalID) {
                    throw new Error(getText("detailErrorNoHandlingUnitCreated", [oParams.manufacturingOrder]));
                }
                return oHandlingUnit;
            });
        },

        // Task di movimento libero (S999) per l'intera HU; restituisce i dati che servono a
        // _confirmWarehouseTask (chiave del task ed ETag).
        _createHandlingUnitWarehouseTask: function (sCsrfToken, sPlant, sHandlingUnit, sStorageBin) {
            return fetch(WAREHOUSE_TASK_SERVICE_URL, {
                method: "POST",
                credentials: "same-origin",
                cache: "no-store",
                headers: {
                    "Content-Type": "application/json",
                    Accept: "application/json",
                    "X-CSRF-Token": sCsrfToken
                },
                body: JSON.stringify({
                    EWMWarehouse: sPlant,
                    WarehouseProcessType: TRANSFER_WAREHOUSE_PROCESS_TYPE,
                    SourceHandlingUnit: sHandlingUnit,
                    DestinationStorageBin: sStorageBin
                })
            }).then(function (oResponse) {
                if (!oResponse.ok) {
                    return buildHttpError(oResponse).then(function (oError) {
                        throw oError;
                    });
                }
                return oResponse.json();
            }).then(function (oData) {
                return {
                    plant: oData.EWMWarehouse,
                    warehouseTask: oData.WarehouseTask,
                    warehouseTaskItem: String(oData.WarehouseTaskItem),
                    eTag: oData["@odata.etag"]
                };
            });
        },

        // Elimina le HU orfane del batch: imballate (PackDiscreteMfgAutomatically) ma senza entrata
        // merci (Warehouse vuoto, non in stock), lasciate da un tentativo che si è fermato dopo
        // l'imballo. Occupano la quantità imballabile dell'ordine e, avendo una quantità magari
        // diversa da quella del nuovo pallet, non si possono riusare. Si toccano solo quelle create
        // da più di ORPHAN_HANDLING_UNIT_MIN_AGE_MS, per non eliminare l'HU di un altro utente che
        // sta creando un pallet in questo momento. Un errore di eliminazione non blocca il flusso:
        // al più sarà l'imballo a segnalare la quantità insufficiente.
        _deleteOrphanHandlingUnits: function (sCsrfToken, sMaterial, sBatch) {
            var sFilter = "_HandlingUnitItem/any(i:i/Batch eq '" + sBatch.replace(/'/g, "''")
                + "' and i/Material eq '" + sMaterial.replace(/'/g, "''") + "')";
            var sUrl = HANDLING_UNIT_SERVICE_URL
                + "?$filter=" + encodeURIComponent(sFilter)
                + "&$select=HandlingUnitExternalID,Warehouse,EWMHandlingUnitIsInStock,CreationDateTime";
            //var iMaxCreationTime = Date.now() - ORPHAN_HANDLING_UNIT_MIN_AGE_MS;

            return fetch(sUrl, {
                method: "GET",
                credentials: "same-origin",
                cache: "no-store",
                headers: { Accept: "application/json" }
            }).then(function (oResponse) {
                if (!oResponse.ok) {
                    return buildHttpError(oResponse).then(function (oError) {
                        throw oError;
                    });
                }
                return oResponse.json();
            }).then(function (oData) {
                var aOrphans = (oData.value || []).filter(function (oHandlingUnit) {
                    var iCreationTime = Date.parse(oHandlingUnit.CreationDateTime);
                    return !oHandlingUnit.Warehouse
                        && !oHandlingUnit.EWMHandlingUnitIsInStock
                        && !isNaN(iCreationTime)
                        // && iCreationTime <= iMaxCreationTime;
                });

                return Promise.all(aOrphans.map(function (oHandlingUnit) {
                    var sDeleteUrl = HANDLING_UNIT_SERVICE_URL
                        + "(HandlingUnitExternalID='" + encodeURIComponent(oHandlingUnit.HandlingUnitExternalID.replace(/'/g, "''"))
                        + "',Warehouse='')";
                    return fetch(sDeleteUrl, {
                        method: "DELETE",
                        credentials: "same-origin",
                        cache: "no-store",
                        headers: {
                            Accept: "application/json",
                            "X-CSRF-Token": sCsrfToken,
                            "If-Match": oHandlingUnit["@odata.etag"] || "*"
                        }
                    }).then(function (oResponse) {
                        if (!oResponse.ok) {
                            console.warn("Eliminazione HU orfana " + oHandlingUnit.HandlingUnitExternalID + " non riuscita: " + oResponse.status);
                        }
                    });
                }));
            }).catch(function (oError) {
                console.warn("Ricerca/eliminazione HU orfane non riuscita: " + oError.message);
            });
        },

        // Entrata merci dell'HU. Un 502/503/504 è un timeout del gateway: S/4 può aver registrato
        // comunque l'entrata merci. Prima di ritentare si rilegge l'HU (per numero: dopo l'entrata
        // merci il Warehouse, che fa parte della chiave, passa da "" al numero magazzino): se è in
        // stock l'entrata merci è avvenuta e si prosegue, altrimenti si ripete il POST con l'ETag
        // aggiornato.
        _postDiscreteMfgGoodsReceipt: function (sCsrfToken, oHandlingUnit, iAttemptsLeft) {
            var that = this;
            if (iAttemptsLeft === undefined) {
                iAttemptsLeft = GOODS_RECEIPT_MAX_ATTEMPTS;
            }
            var sHandlingUnitUrl = HANDLING_UNIT_SERVICE_URL
                + "(HandlingUnitExternalID='" + encodeURIComponent(oHandlingUnit.HandlingUnitExternalID.replace(/'/g, "''"))
                + "',Warehouse='" + encodeURIComponent((oHandlingUnit.Warehouse || "").replace(/'/g, "''")) + "')";
            var sETag = oHandlingUnit["@odata.etag"];

            return fetch(sHandlingUnitUrl + "/" + POST_DISCRETE_MFG_GOODS_RECEIPT_ACTION, {
                method: "POST",
                credentials: "same-origin",
                cache: "no-store",
                headers: {
                    "Content-Type": "application/json",
                    Accept: "application/json",
                    "X-CSRF-Token": sCsrfToken,
                    "If-Match": sETag
                },
                body: JSON.stringify({})
            }).then(function (oResponse) {
                if (oResponse.ok) {
                    return undefined;
                }
                if (!isGatewayTimeout(oResponse.status) || iAttemptsLeft <= 1) {
                    return buildHttpError(oResponse).then(function (oError) {
                        throw oError;
                    });
                }
                return that._waitAndReadHandlingUnit(oHandlingUnit.HandlingUnitExternalID, iAttemptsLeft - 1).then(function (oRead) {
                    if (!oRead.data) {
                        throw new Error(getText("detailErrorCreatingPallet"));
                    }
                    if (oRead.data.Warehouse || oRead.data.EWMHandlingUnitIsInStock || oRead.data["@odata.etag"] !== sETag) {
                        return undefined; // entrata merci già registrata
                    }
                    return that._postDiscreteMfgGoodsReceipt(oRead.csrfToken || sCsrfToken, Object.assign({}, oHandlingUnit, oRead.data), iAttemptsLeft - 1);
                });
            });
        },

        // Attende e rilegge l'HU per numero, qualunque sia il Warehouse (ETag e token CSRF
        // aggiornati); ritenta la lettura se anche questa va in timeout. data = null se non trovata.
        _waitAndReadHandlingUnit: function (sHandlingUnitExternalID, iAttemptsLeft) {
            var that = this;
            var sUrl = HANDLING_UNIT_SERVICE_URL + "?$filter="
                + encodeURIComponent("HandlingUnitExternalID eq '" + sHandlingUnitExternalID.replace(/'/g, "''") + "'");
            return delay(GOODS_RECEIPT_RETRY_DELAY_MS).then(function () {
                return fetch(sUrl, {
                    method: "GET",
                    credentials: "same-origin",
                    cache: "no-store",
                    headers: { "X-CSRF-Token": "Fetch", Accept: "application/json" }
                });
            }).then(function (oResponse) {
                if (!oResponse.ok) {
                    if (isGatewayTimeout(oResponse.status) && iAttemptsLeft > 1) {
                        return that._waitAndReadHandlingUnit(sHandlingUnitExternalID, iAttemptsLeft - 1);
                    }
                    return buildHttpError(oResponse).then(function (oError) {
                        throw oError;
                    });
                }
                var sCsrfToken = oResponse.headers.get("x-csrf-token");
                return oResponse.json().then(function (oData) {
                    var aHandlingUnits = oData.value || [];
                    // Preferisce l'HU già in un magazzino (entrata merci fatta) se ce ne fosse più d'una.
                    var oHandlingUnit = aHandlingUnits.find(function (oCandidate) {
                        return oCandidate.Warehouse;
                    }) || aHandlingUnits[0] || null;
                    return { csrfToken: sCsrfToken, data: oHandlingUnit };
                });
            });
        },

        _fetchProductionOrderItemBatch: function (sManufacturingOrder) {
            var sUrl = PRODUCTION_ORDER_ITEM_SERVICE_URL
                + "(ManufacturingOrder='" + encodeURIComponent(sManufacturingOrder.replace(/'/g, "''")) + "',ManufacturingOrderItem='0001')";

            return fetch(sUrl, {
                method: "GET",
                credentials: "same-origin",
                cache: "no-store",
                headers: { Accept: "application/json" }
            }).then(function (oResponse) {
                if (!oResponse.ok) {
                    return buildHttpError(oResponse).then(function (oError) {
                        throw oError;
                    });
                }
                return oResponse.json();
            }).then(function (oData) {
                var sBatch = oData.d && oData.d.Batch;
                if (!sBatch) {
                    throw new Error(getText("detailErrorNoOrderItemBatch", [sManufacturingOrder]));
                }
                return sBatch;
            });
        },

        // Una sola PATCH del batch con data di produzione (istante esatto, ms) e, se indicata,
        // scadenza del campo "Data di scadenza materiale" (mezzanotte UTC come nel flusso attuale).
        // ManufactureDate è obbligatoria (senza, S/4 risponde "Inserire la data di produzione").
        _updateBatchManufactureDate: function (sMaterial, sBatch, oManufactureDate, oExpiryDate) {
            var oPayload = {
                ManufactureDate: "/Date(" + oManufactureDate.getTime() + ")/"
            };
            if (oExpiryDate) {
                oPayload.ShelfLifeExpirationDate = toODataV2DateLiteral(oExpiryDate);
            }
            return this._patchBatch(sMaterial, sBatch, oPayload);
        },

        // Restituisce il PackingInstructionNumber <materiale di imballaggio>_<materiale>
        // (es. PMBIGBAG_D-6335). GET su PackingInstructionHeader filtrata per quel numero (con
        // fetch del token CSRF): se esiste e non è cancellata si usa; altrimenti POST che la crea con il token
        // appena letto, poi si usa il numero creato.
        _ensurePackingInstruction: function (sPackagingMaterial, sMaterial, sMaterialUnit) {
            var that = this;
            var sPackingInstructionNumber = sPackagingMaterial + "_" + sMaterial;
            var sUrl = PACKING_INSTRUCTION_HEADER_SERVICE_URL
                + "?$filter=" + encodeURIComponent("PackingInstructionNumber eq '" + sPackingInstructionNumber.replace(/'/g, "''") + "'")
                + "&$select=PackingInstructionNumber,PackingInstructionIsDeleted";

            return fetch(sUrl, {
                method: "GET",
                credentials: "same-origin",
                cache: "no-store",
                headers: { "X-CSRF-Token": "Fetch", Accept: "application/json" }
            }).then(function (oResponse) {
                if (!oResponse.ok) {
                    return buildHttpError(oResponse).then(function (oError) {
                        throw oError;
                    });
                }
                var sCsrfToken = oResponse.headers.get("x-csrf-token");
                return oResponse.json().then(function (oData) {
                    var aResults = (oData.d && oData.d.results) || oData.value || [];
                    // Le packing instruction cancellate non contano: in quel caso se ne crea una nuova.
                    var bExists = aResults.some(function (oEntry) {
                        return oEntry.PackingInstructionNumber === sPackingInstructionNumber
                            && !oEntry.PackingInstructionIsDeleted;
                    });
                    if (bExists) {
                        return sPackingInstructionNumber;
                    }

                    // Unità base del materiale di imballaggio, letta solo quando serve la POST.
                    return that._fetchProductBaseUnit(sPackagingMaterial).then(function (sPackagingUnit) {
                        return that._createPackingInstruction(sCsrfToken, sPackingInstructionNumber,
                            sPackagingMaterial, sPackagingUnit || PACKING_INSTRUCTION_PACKAGING_UNIT, sMaterial, sMaterialUnit);
                    });
                });
            });
        },

        // Unità di misura base (formato esterno, es. "PC") di un prodotto da API_PRODUCT_SRV.
        _fetchProductBaseUnit: function (sProduct) {
            var sUrl = PRODUCT_SERVICE_URL + "('" + encodeURIComponent(sProduct.replace(/'/g, "''")) + "')?$select=Product,BaseUnit";
            return fetch(sUrl, {
                credentials: "same-origin",
                cache: "no-store",
                headers: { Accept: "application/json" }
            }).then(function (oResponse) {
                if (!oResponse.ok) {
                    return buildHttpError(oResponse).then(function (oError) {
                        throw oError;
                    });
                }
                return oResponse.json();
            }).then(function (oData) {
                var oProduct = (oData && oData.d) || oData || {};
                return oProduct.BaseUnit || "";
            });
        },

        // POST su PackingInstructionHeader: crea la packing instruction e restituisce il numero.
        _createPackingInstruction: function (sCsrfToken, sPackingInstructionNumber, sPackagingMaterial, sPackagingUnit, sMaterial, sMaterialUnit) {
            return fetch(PACKING_INSTRUCTION_HEADER_SERVICE_URL, {
                method: "POST",
                credentials: "same-origin",
                cache: "no-store",
                headers: {
                    "Content-Type": "application/json",
                    Accept: "application/json",
                    "X-CSRF-Token": sCsrfToken
                },
                body: JSON.stringify({
                    PackingInstructionNumber: sPackingInstructionNumber,
                    PackingInstructionCheckProfSts: "01",
                    to_PackingInstructionComponent: [
                        {
                            Material: sPackagingMaterial,
                            PackingInstructionItemCategory: "P",
                            PackingInstructionItmTargetQty: "1",
                            UnitOfMeasure: sPackagingUnit
                        },
                        {
                            Material: sMaterial,
                            PackingInstructionItemCategory: "M",
                            // Target = massimo per HU: con un target piccolo l'imballo automatico
                            // divide la quantità in tante HU (es. 2 KG / 0.001 = 2000 HU → 504).
                            // Molto alto, così qualunque quantità inserita finisce in una sola HU.
                            PackingInstructionItmTargetQty: "999999",
                            // Vincoli S/4: target >= minimo e target multiplo dell'arrotondamento.
                            PackingInstructionItemMinQty: "0.001",
                            PackingInstructionItemRndQty: "0.001",
                            UnitOfMeasure: sMaterialUnit
                        }
                    ],
                    to_PackingInstructionText: [
                        // Un testo per lingua (Language fa parte della chiave del testo).
                        {
                            PackingInstructionText: "PI for Reference Material " + sMaterial,
                            Language: "EN"
                        },
                        {
                            PackingInstructionText: "PI per materiale di riferimento " + sMaterial,
                            Language: "IT"
                        }
                    ]
                })
            }).then(function (oResponse) {
                if (!oResponse.ok) {
                    return buildHttpError(oResponse).then(function (oError) {
                        throw oError;
                    });
                }
                return sPackingInstructionNumber;
            });
        },

        // GET del batch (token CSRF ed ETag aggiornati) e PATCH con il payload indicato.
        _patchBatch: function (sMaterial, sBatch, oPayload) {
            var sUrl = BATCH_SERVICE_URL + buildBatchKey(sMaterial, sBatch);

            return fetch(sUrl, {
                method: "GET",
                credentials: "same-origin",
                cache: "no-store",
                headers: { "X-CSRF-Token": "Fetch", Accept: "application/json" }
            }).then(function (oResponse) {
                if (!oResponse.ok) {
                    return buildHttpError(oResponse).then(function (oError) {
                        throw oError;
                    });
                }

                return fetch(sUrl, {
                    method: "PATCH",
                    credentials: "same-origin",
                    cache: "no-store",
                    headers: {
                        "Content-Type": "application/json",
                        Accept: "application/json",
                        "X-CSRF-Token": oResponse.headers.get("x-csrf-token"),
                        "If-Match": oResponse.headers.get("etag")
                    },
                    body: JSON.stringify(oPayload)
                });
            }).then(function (oResponse) {
                if (!oResponse.ok) {
                    return buildHttpError(oResponse).then(function (oError) {
                        throw oError;
                    });
                }
            });
        },

        _runCreatePalletFlow: function (oProductionOrderContext, oRowValues) {
            var sManufacturingOrder = oProductionOrderContext.getProperty("ManufacturingOrder");
            var sPlant = oProductionOrderContext.getProperty("Plant");
            var sStorageLocation = oProductionOrderContext.getProperty("StorageLocation");
            var sMaterial = oProductionOrderContext.getProperty("Material");
            var sStorageBin = this.getView().getModel("storageBinDetails").getProperty("/EWMStorageBin");
            var sStorageType = this.getView().getModel("storageBinDetails").getProperty("/EWMStorageType");
            var oPostingDate = this.getView().getModel("uiState").getProperty("/postingDate");
            var iPalletNumber = parseInt(this.getView().getModel("packingSummary").getProperty("/PalletCount"), 10) || 0;

            // Checked before posting anything: without a bin the flow would stop after the goods movement
            if (!sStorageBin || !sStorageType) {
                var oMissingBinError = new Error(getText("detailErrorStorageBinNotFound", [sPlant, this.getView().getModel("productionLine").getProperty("/WorkCenter")]));
                MessageBox.error(oMissingBinError.message);
                return Promise.reject(oMissingBinError);
            }

            var that = this;
            var oView = this.getView();
            oView.setBusy(true);

            return this._createMaterialDocument({
                manufacturingOrder: sManufacturingOrder,
                plant: sPlant,
                storageLocation: sStorageLocation,
                storageBin: sStorageBin,
                storageType: sStorageType,
                material: sMaterial,
                postingDate: oPostingDate,
                packagingMaterial: oRowValues.packagingMaterial,
                quantityAU: oRowValues.quantityAU,
                unit: oRowValues.unit,
                palletNumber: iPalletNumber,
                materialExpiryDate: oRowValues.materialExpiryDate
            }).then(function (oResult) {
                var sMaterialDocument = oResult.materialDocument;
                that._showPalletCreatedDialog(sMaterial, sMaterialDocument, oResult.warehouseTask, oResult.inboundDelivery, extractHandlingUnitSscc(oResult.handlingUnit), oRowValues.huTypeDescription);
                that._refreshProductionOrder();
                that._fetchProductionLine(sManufacturingOrder);
                oView.setBusy(false);
                return sMaterialDocument;
            }).catch(function (oError) {
                oView.setBusy(false);
                if (!SessionExpiredHandler.isSessionExpired()) {
                    MessageBox.error(oError.message || getText("detailErrorCreatingPallet"));
                }
                throw oError;
            });
        },

        _createMaterialDocument: function (oParams) {
            var that = this;
            var sCapturedBatch;
            var sCapturedWarehouseTask;
            var sCapturedStockCsrfToken;
            var sCapturedTransferStockToken;
            var pMaterialDescription = this._fetchMaterialDescription(oParams.material);

            return this._postMaterialDocumentHeader(oParams).then(function (oCreationResult) {
                if (!oCreationResult.deliveryNumber) {
                    throw new Error(getText("detailErrorNoInboundDelivery", [oCreationResult.materialDocument]));
                }

                var sDeliveryNumber = oCreationResult.deliveryNumber;

                return that._fetchWarehouseInboundDeliveryHead(sDeliveryNumber).then(function (oDeliveryHead) {
                    return that._postGoodsReceiptForDelivery(sDeliveryNumber, oDeliveryHead);
                }).then(function () {
                    return that._createAndConfirmWarehouseTask(oParams.plant, sDeliveryNumber);
                }).then(function (sWarehouseTask) {
                    sCapturedWarehouseTask = sWarehouseTask;
                    return that._fetchDeliveryBatch(sDeliveryNumber);
                }).then(function (sBatch) {
                    sCapturedBatch = sBatch;
                    return that._fetchStockItemUuid(oParams.plant, oParams.material, sBatch, {
                        storageBin: oParams.storageBin,
                        storageType: oParams.storageType,
                        quantityAU: oParams.quantityAU,
                        unit: oParams.unit
                    });
                }).then(function (oStockItem) {
                    sCapturedStockCsrfToken = oStockItem.csrfToken;
                    sCapturedTransferStockToken = oStockItem.transferStockToken;
                    return that._updateBatchExpiryDate(oParams.material, sCapturedBatch, oParams.materialExpiryDate).then(function () {
                        return that._createHandlingUnit({
                            plant: oParams.plant,
                            packagingMaterial: oParams.packagingMaterial,
                            storageBin: oParams.storageBin,
                            storageLocation: oParams.storageLocation,
                            stockItemUUID: oStockItem.stockItemUUID,
                            quantityAU: oParams.quantityAU,
                            unit: oParams.unit,
                            palletNumber: oParams.palletNumber
                        });
                    });
                }).then(function (oHandlingUnit) {
                    return pMaterialDescription.then(function (sMaterialDescription) {
                        return {
                            materialDocument: oCreationResult.materialDocument,
                            handlingUnit: oHandlingUnit,
                            batch: sCapturedBatch,
                            warehouseTask: sCapturedWarehouseTask,
                            inboundDelivery: sDeliveryNumber,
                            materialDescription: sMaterialDescription,
                            stockCsrfToken: sCapturedStockCsrfToken,
                            transferStockToken: sCapturedTransferStockToken
                        };
                    });
                });
            });
        },

        _updateBatchExpiryDate: function (sMaterial, sBatch, oExpiryDate) {
            var sUrl = BATCH_SERVICE_URL + buildBatchKey(sMaterial, sBatch);

            return fetch(sUrl, {
                method: "GET",
                credentials: "same-origin",
                cache: "no-store",
                headers: { "X-CSRF-Token": "Fetch", Accept: "application/json" }
            }).then(function (oResponse) {
                if (!oResponse.ok) {
                    return buildHttpError(oResponse).then(function (oError) {
                        throw oError;
                    });
                }

                return fetch(sUrl, {
                    method: "PATCH",
                    credentials: "same-origin",
                    cache: "no-store",
                    headers: {
                        "Content-Type": "application/json",
                        Accept: "application/json",
                        "X-CSRF-Token": oResponse.headers.get("x-csrf-token"),
                        "If-Match": oResponse.headers.get("etag")
                    },
                    body: JSON.stringify({ ShelfLifeExpirationDate: toODataV2DateLiteral(oExpiryDate) })
                });
            }).then(function (oResponse) {
                if (!oResponse.ok) {
                    return buildHttpError(oResponse).then(function (oError) {
                        throw oError;
                    });
                }
            });
        },

        // Stessa regola della colonna Descrizione della lista ordini: descrizione nella lingua di accesso.
        _fetchMaterialDescription: function (sMaterial) {
            if (!sMaterial) {
                return Promise.resolve("");
            }

            var sLanguage = UserLanguage.getIsoLanguage();
            var sFilter = "Product eq '" + sMaterial.replace(/'/g, "''") + "' and Language eq '" + sLanguage.replace(/'/g, "''") + "'";
            var sUrl = PRODUCT_DESCRIPTION_URL + "?$filter=" + encodeURIComponent(sFilter) + "&$select=ProductDescription";

            return fetch(sUrl, { headers: { Accept: "application/json" } }).then(function (oResponse) {
                if (!oResponse.ok) {
                    throw new Error(oResponse.status + " " + oResponse.statusText);
                }
                return oResponse.json();
            }).then(function (oData) {
                var aResults = (oData.d && oData.d.results) || oData.value || [];
                return aResults.length > 0 ? aResults[0].ProductDescription : "";
            }).catch(function () {
                return "";
            });
        },

        _postMaterialDocumentHeader: function (oParams, bAllowCsrfRetry) {
            var that = this;
            var sDate = toODataDateTimeString(oParams.postingDate);
            var sExpiryDate = toODataDateTimeString(oParams.materialExpiryDate);
            var oPayload = {
                d: {
                    DocumentDate: sDate,
                    PostingDate: sDate,
                    GoodsMovementCode: "02",
                    to_MaterialDocumentItem: [
                        {
                            GoodsMovementType: "101",
                            GoodsMovementRefDocType: "F",
                            Material: oParams.material,
                            Plant: oParams.plant,
                            StorageLocation: oParams.storageLocation,
                            ManufacturingOrder: oParams.manufacturingOrder,
                            QuantityInEntryUnit: String(oParams.quantityAU),
                            EntryUnit: oParams.unit,
                            ManufactureDate: sDate,
                            ShelfLifeExpirationDate: sExpiryDate,
                        }
                    ]
                }
            };

            if (bAllowCsrfRetry === undefined) {
                bAllowCsrfRetry = true;
            }

            return fetchCsrfToken(MATERIAL_DOCUMENT_SERVICE_ROOT_URL).then(function (sCsrfToken) {
                return fetch(MATERIAL_DOCUMENT_HEADER_SERVICE_URL, {
                    method: "POST",
                    credentials: "same-origin",
                    cache: "no-store",
                    headers: {
                        "Content-Type": "application/json",
                        Accept: "application/json",
                        "X-CSRF-Token": sCsrfToken
                    },
                    body: JSON.stringify(oPayload)
                });
            }).then(function (oResponse) {
                if (oResponse.status === 403 && bAllowCsrfRetry) {
                    return that._postMaterialDocumentHeader(oParams, false);
                }

                if (!oResponse.ok) {
                    return buildHttpError(oResponse).then(function (oError) {
                        throw oError;
                    });
                }

                var sSapMessageHeader = oResponse.headers.get("sap-message");
                var sDeliveryNumber = extractMessageV1ByCode(sSapMessageHeader, DELIVERY_CREATED_MESSAGE_CODE);
                return oResponse.json().then(function (oData) {
                    return {
                        materialDocument: (oData.d && oData.d.MaterialDocument) || "",
                        deliveryNumber: sDeliveryNumber
                    };
                });
            });
        },

        _fetchWarehouseInboundDeliveryHead: function (sDeliveryNumber, iAttemptsLeft) {
            var that = this;
            if (iAttemptsLeft === undefined) {
                iAttemptsLeft = LOOKUP_MAX_ATTEMPTS;
            }

            var sUrl = WHSE_INBOUND_DELIVERY_HEAD_SERVICE_URL + buildWhseInboundDeliveryHeadKey(sDeliveryNumber);

            return fetch(sUrl, {
                method: "GET",
                credentials: "same-origin",
                cache: "no-store",
                headers: { "X-CSRF-Token": "Fetch", Accept: "application/json" }
            }).then(function (oResponse) {
                if (!oResponse.ok) {
                    if (iAttemptsLeft > 1) {
                        return delay(LOOKUP_RETRY_DELAY_MS).then(function () {
                            return that._fetchWarehouseInboundDeliveryHead(sDeliveryNumber, iAttemptsLeft - 1);
                        });
                    }
                    return buildHttpError(oResponse).then(function (oError) {
                        throw oError;
                    });
                }

                var sCsrfToken = oResponse.headers.get("x-csrf-token");
                return oResponse.json().then(function (oData) {
                    return {
                        csrfToken: sCsrfToken,
                        eTag: oData["@odata.etag"]
                    };
                });
            });
        },

        _postGoodsReceiptForDelivery: function (sDeliveryNumber, oDeliveryHead) {
            var sUrl = WHSE_INBOUND_DELIVERY_HEAD_SERVICE_URL
                + buildWhseInboundDeliveryHeadKey(sDeliveryNumber)
                + "/" + POST_GOODS_RECEIPT_ACTION;

            return fetch(sUrl, {
                method: "POST",
                credentials: "same-origin",
                headers: {
                    "Content-Type": "application/json",
                    Accept: "application/json",
                    "X-CSRF-Token": oDeliveryHead.csrfToken,
                    "If-Match": oDeliveryHead.eTag
                },
                body: JSON.stringify({})
            }).then(function (oResponse) {
                if (!oResponse.ok) {
                    return buildHttpError(oResponse).then(function (oError) {
                        throw oError;
                    });
                }
            });
        },

        _createAndConfirmWarehouseTask: function (sPlant, sDeliveryNumber) {
            var that = this;
            var sWarehouseTaskToken;

            return fetchCsrfToken(WAREHOUSE_TASK_SERVICE_URL).then(function (sCsrfToken) {
                sWarehouseTaskToken = sCsrfToken;
                return fetch(WAREHOUSE_TASK_SERVICE_URL, {
                    method: "POST",
                    credentials: "same-origin",
                    cache: "no-store",
                    headers: {
                        "Content-Type": "application/json",
                        Accept: "application/json",
                        "X-CSRF-Token": sWarehouseTaskToken
                    },
                    body: JSON.stringify({ EWMDelivery: sDeliveryNumber })
                });
            }).then(function (oResponse) {
                if (!oResponse.ok) {
                    return buildHttpError(oResponse).then(function (oError) {
                        throw oError;
                    });
                }
                return that._fetchWarehouseTaskForDelivery(sPlant, sDeliveryNumber);
            }).then(function (oWarehouseTask) {
                return that._confirmWarehouseTask(sWarehouseTaskToken, oWarehouseTask).then(function () {
                    return oWarehouseTask.warehouseTask;
                });
            });
        },

        _fetchWarehouseTaskForDelivery: function (sPlant, sDeliveryNumber, iAttemptsLeft) {
            var that = this;
            if (iAttemptsLeft === undefined) {
                iAttemptsLeft = LOOKUP_MAX_ATTEMPTS;
            }

            var sEscapedPlant = sPlant.replace(/'/g, "''");
            var sEscapedDelivery = sDeliveryNumber.replace(/'/g, "''");
            var sUrl = WAREHOUSE_TASK_SERVICE_URL
                + "?$filter=" + encodeURIComponent("EWMWarehouse eq '" + sEscapedPlant + "' and EWMDelivery eq '" + sEscapedDelivery + "'");

            return fetch(sUrl, {
                method: "GET",
                credentials: "same-origin",
                cache: "no-store",
                headers: { Accept: "application/json" }
            }).then(function (oResponse) {
                if (!oResponse.ok) {
                    return buildHttpError(oResponse).then(function (oError) {
                        throw oError;
                    });
                }
                return oResponse.json();
            }).then(function (oData) {
                var aResults = oData.value || [];
                if (aResults.length === 0) {
                    if (iAttemptsLeft > 1) {
                        return delay(LOOKUP_RETRY_DELAY_MS).then(function () {
                            return that._fetchWarehouseTaskForDelivery(sPlant, sDeliveryNumber, iAttemptsLeft - 1);
                        });
                    }
                    throw new Error(getText("detailErrorNoWarehouseTask", [sDeliveryNumber]));
                }

                return {
                    plant: sPlant,
                    warehouseTask: aResults[0].WarehouseTask,
                    warehouseTaskItem: aResults[0].WarehouseTaskItem,
                    eTag: aResults[0]["@odata.etag"]
                };
            });
        },

        _confirmWarehouseTask: function (sCsrfToken, oWarehouseTask) {
            var sUrl = WAREHOUSE_TASK_SERVICE_URL
                + buildWarehouseTaskKey(oWarehouseTask.plant, oWarehouseTask.warehouseTask, oWarehouseTask.warehouseTaskItem)
                + "/" + CONFIRM_WAREHOUSE_TASK_ACTION;

            return fetch(sUrl, {
                method: "POST",
                credentials: "same-origin",
                headers: {
                    "Content-Type": "application/json",
                    Accept: "application/json",
                    "X-CSRF-Token": sCsrfToken,
                    "If-Match": oWarehouseTask.eTag
                },
                body: JSON.stringify({ DirectWhseTaskConfIsAllowed: true })
            }).then(function (oResponse) {
                if (!oResponse.ok) {
                    return buildHttpError(oResponse).then(function (oError) {
                        throw oError;
                    });
                }
            });
        },

        _fetchDeliveryBatch: function (sDeliveryNumber) {
            var sUrl = WHSE_INBOUND_DELIVERY_HEAD_SERVICE_URL
                + buildWhseInboundDeliveryHeadPositionalKey(sDeliveryNumber)
                + "?$expand=" + encodeURIComponent("_WhseInbDeliveryItem($expand=*)");

            return fetch(sUrl, {
                method: "GET",
                credentials: "same-origin",
                cache: "no-store",
                headers: { Accept: "application/json" }
            }).then(function (oResponse) {
                if (!oResponse.ok) {
                    return buildHttpError(oResponse).then(function (oError) {
                        throw oError;
                    });
                }
                return oResponse.json();
            }).then(function (oData) {
                var aItems = oData._WhseInbDeliveryItem || [];
                if (aItems.length === 0) {
                    throw new Error(getText("detailErrorNoDeliveryItem", [sDeliveryNumber]));
                }
                return aItems[0].Batch;
            });
        },

        _queryPhysicalStock: function (sPlant, sMaterial, sBatch) {
            var sEscapedPlant = sPlant.replace(/'/g, "''");
            var sEscapedMaterial = sMaterial.replace(/'/g, "''");
            var sEscapedBatch = sBatch.replace(/'/g, "''");
            var sUrl = WHSE_PHYSICAL_STOCK_PRODUCTS_SERVICE_URL
                + "?$filter=" + encodeURIComponent(
                    "EWMWarehouse eq '" + sEscapedPlant + "' and Product eq '" + sEscapedMaterial + "' and Batch eq '" + sEscapedBatch + "'"
                );

            return fetch(sUrl, {
                method: "GET",
                credentials: "same-origin",
                cache: "no-store",
                headers: { "X-CSRF-Token": "Fetch", Accept: "application/json" }
            }).then(function (oResponse) {
                if (!oResponse.ok) {
                    return buildHttpError(oResponse).then(function (oError) {
                        throw oError;
                    });
                }
                var sCsrfToken = oResponse.headers.get("x-csrf-token");
                return oResponse.json().then(function (oData) {
                    return { data: oData, csrfToken: sCsrfToken };
                });
            });
        },

        _fetchStockItemUuid: function (sPlant, sMaterial, sBatch, oTransferParams, iAttemptsLeft) {
            var that = this;
            if (iAttemptsLeft === undefined) {
                iAttemptsLeft = LOOKUP_MAX_ATTEMPTS;
            }

            return this._queryPhysicalStock(sPlant, sMaterial, sBatch).then(function (oResult) {
                var aResults = oResult.data.value || [];
                var oStock = aResults.filter(function (oEntry) {
                    return !oEntry.HandlingUnitNumber;
                })[0];

                if (!oStock) {
                    if (iAttemptsLeft > 1) {
                        return delay(LOOKUP_RETRY_DELAY_MS).then(function () {
                            return that._fetchStockItemUuid(sPlant, sMaterial, sBatch, oTransferParams, iAttemptsLeft - 1);
                        });
                    }
                    throw new Error(getText("detailErrorNoStockWithoutHu", [sBatch]));
                }

                var oStockResult = { stockItemUUID: oStock.StockItemUUID, csrfToken: oResult.csrfToken };

                var oMatchingFreeStock = aResults.filter(function (oEntry) {
                    return oEntry.EWMStorageBin === oTransferParams.storageBin
                        && oEntry.HandlingUnitNumber === ""
                        && Number(oEntry.EWMStockQuantityInBaseUnit) === Number(oTransferParams.quantityAU);
                })[0];

                if (oMatchingFreeStock) {
                    oStockResult.stockItemUUID = oMatchingFreeStock.StockItemUUID;
                    return oStockResult;
                }

                var aMismatchedItems = aResults.filter(function (oEntry) {
                    return oEntry.EWMStorageBin !== oTransferParams.storageBin;
                });

                return fetchCsrfToken(WAREHOUSE_TASK_SERVICE_URL).then(function (sTransferStockToken) {
                    oStockResult.transferStockToken = sTransferStockToken;

                    return that._transferStockToDestinationBin(sTransferStockToken, aMismatchedItems[0], oTransferParams).then(function () {
                        return that._fetchStockItemUuidAfterTransfer(sPlant, sMaterial, sBatch, oTransferParams, oStockResult);
                    });
                });
            });
        },

        _fetchStockItemUuidAfterTransfer: function (sPlant, sMaterial, sBatch, oTransferParams, oStockResult, iAttemptsLeft) {
            var that = this;
            if (iAttemptsLeft === undefined) {
                iAttemptsLeft = LOOKUP_MAX_ATTEMPTS;
            }

            return this._queryPhysicalStock(sPlant, sMaterial, sBatch).then(function (oResult) {
                var aResults = oResult.data.value || [];
                var oNewStock = aResults.filter(function (oEntry) {
                    return !oEntry.HandlingUnitNumber && oEntry.EWMStorageBin === oTransferParams.storageBin;
                })[0];

                if (!oNewStock) {
                    if (iAttemptsLeft > 1) {
                        return delay(LOOKUP_RETRY_DELAY_MS).then(function () {
                            return that._fetchStockItemUuidAfterTransfer(sPlant, sMaterial, sBatch, oTransferParams, oStockResult, iAttemptsLeft - 1);
                        });
                    }
                    throw new Error(getText("detailErrorNoStockInNewBin", [oTransferParams.storageBin]));
                }

                oStockResult.stockItemUUID = oNewStock.StockItemUUID;
                return oStockResult;
            });
        },

        _transferStockToDestinationBin: function (sCsrfToken, oItem, oTransferParams) {
            var that = this;
            var oPayload = {
                EWMWarehouse: oItem.EWMWarehouse,
                WarehouseProcessType: TRANSFER_WAREHOUSE_PROCESS_TYPE,
                Product: oItem.Product,
                Batch: oItem.Batch,
                TargetQuantityInAltvUnit: Number(oTransferParams.quantityAU),
                AlternativeUnit: oTransferParams.unit,
                EWMStockType: oItem.EWMStockType,
                EWMStockOwner: oItem.EWMStockOwner,
                EntitledToDisposeParty: oItem.EntitledToDisposeParty,
                SourceStorageType: oItem.EWMStorageType,
                SourceStorageBin: oItem.EWMStorageBin,
                DestinationStorageType: oTransferParams.storageType,
                DestinationStorageBin: oTransferParams.storageBin
            };

            return fetch(WAREHOUSE_TASK_SERVICE_URL, {
                method: "POST",
                credentials: "same-origin",
                cache: "no-store",
                headers: {
                    "Content-Type": "application/json",
                    Accept: "application/json",
                    "X-CSRF-Token": sCsrfToken
                },
                body: JSON.stringify(oPayload)
            }).then(function (oResponse) {
                if (!oResponse.ok) {
                    return buildHttpError(oResponse).then(function (oError) {
                        throw oError;
                    });
                }
                return oResponse.json();
            }).then(function (oCreatedWarehouseTask) {
                return that._confirmWarehouseTask(sCsrfToken, {
                    plant: oCreatedWarehouseTask.EWMWarehouse,
                    warehouseTask: oCreatedWarehouseTask.WarehouseTask,
                    warehouseTaskItem: oCreatedWarehouseTask.WarehouseTaskItem,
                    eTag: oCreatedWarehouseTask["@odata.etag"]
                }).then(function () {
                    return oCreatedWarehouseTask;
                });
            });
        },

        _createHandlingUnit: function (oParams, bAllowCsrfRetry) {
            var that = this;
            var oPayload = {
                Warehouse: oParams.plant,
                PackagingMaterial: oParams.packagingMaterial,
                StorageBin: oParams.storageBin,
                StorageLocation: oParams.storageLocation,
                HandlingUnitSecondExternalId: String(oParams.palletNumber || 0),
                _HandlingUnitItem: [
                    {
                        Warehouse: oParams.plant,
                        StockItemUUID: oParams.stockItemUUID,
                        HandlingUnitQuantity: Number(oParams.quantityAU),
                        HandlingUnitQuantityUnit: oParams.unit,
                        HandlingUnitAltUnitOfMeasure: oParams.unit
                    }
                ]
            };

            if (bAllowCsrfRetry === undefined) {
                bAllowCsrfRetry = true;
            }

            return fetchCsrfToken(HANDLING_UNIT_SERVICE_URL).then(function (sCsrfToken) {
                return fetch(HANDLING_UNIT_SERVICE_URL, {
                    method: "POST",
                    credentials: "same-origin",
                    cache: "no-store",
                    headers: {
                        "Content-Type": "application/json",
                        Accept: "application/json",
                        "X-CSRF-Token": sCsrfToken
                    },
                    body: JSON.stringify(oPayload)
                });
            }).then(function (oResponse) {
                if (oResponse.status === 403 && bAllowCsrfRetry) {
                    return that._createHandlingUnit(oParams, false);
                }

                if (!oResponse.ok) {
                    return buildHttpError(oResponse).then(function (oError) {
                        throw oError;
                    });
                }

                return oResponse.json();
            });
        },

        onCreateLastPallet: function () {
            var aRows = this.getView().getModel("lineeItems").getProperty("/items");
            var oRow = aRows && aRows[0];
            var aUnitOptions = (oRow && oRow.UnitOptions) || [];
            var sUnit = oRow ? oRow.Unit : "";

            // Quantità AU e Unità precompilate con i valori della riga della Detail page.
            this.getView().getModel("lastPalletDialog").setData({
                QuantityAU: oRow && oRow.QuantityAU !== null && oRow.QuantityAU !== undefined ? oRow.QuantityAU : "",
                Unit: sUnit,
                UnitOptions: aUnitOptions
            });

            this.byId("createLastPalletDialog").open();
        },

        onCreateLastPalletConfirm: function () {
            var oProductionOrderContext = this.getView().getBindingContext("productionOrder");
            if (!oProductionOrderContext) {
                return;
            }

            var aRows = this.getView().getModel("lineeItems").getProperty("/items");
            var oRow = aRows && aRows[0];
            var oDialogData = this.getView().getModel("lastPalletDialog").getData();

            /*if (this._isQuantityAboveUnpacked(oDialogData.QuantityAU)) {
                MessageBox.error(this.getOwnerComponent().getModel("i18n").getResourceBundle().getText("detailQuantityAboveUnpackedError"));
                return;
            }*/

            // The view's busy state does not cover the dialog, which would stay clickable during the flow
            var oDialog = this.byId("createLastPalletDialog");
            oDialog.setBusy(true);

            this._startCreatePalletFlow(oProductionOrderContext, {
                packagingMaterial: oRow ? oRow.PackagingMaterial : "",
                quantityAU: oDialogData.QuantityAU,
                unit: oDialogData.Unit,
                materialExpiryDate: oRow ? oRow.MaterialExpiryDate : null,
                huTypeDescription: oRow ? oRow.HuTypeDescription : ""
            }).then(function () {
                oDialog.setBusy(false);
                oDialog.close();
            }).catch(function () {
                oDialog.setBusy(false);
                // error already surfaced to the user by _runCreatePalletFlow
            });
        },

        onCreateLastPalletCancel: function () {
            this.byId("createLastPalletDialog").close();
        },

        _showPalletCreatedDialog: function (sMaterial, sMaterialDocument, sWarehouseTask, sInboundDelivery, sHandlingUnit, sHuTypeDescription) {
            var oResourceBundle = this.getOwnerComponent().getModel("i18n").getResourceBundle();
            // Al posto di "Pallet" si mostra la Descrizione tipo HU (se vuota resta "Pallet").
            var sHuType = sHuTypeDescription || oResourceBundle.getText("detailPalletLabelCapitalized");
            // Senza documento materiale (nuovo flusso) il messaggio omette la parte tra parentesi.
            var sMessage = sMaterialDocument
                ? oResourceBundle.getText("detailPalletCreatedMessage", [sMaterial, sMaterialDocument, sHuType])
                : oResourceBundle.getText("detailPalletCreatedMessageNoDocument", [sMaterial, "", sHuType]);
            this.getView().getModel("palletCreatedDialog").setData({
                Message: sMessage,
                HandlingUnitLine: oResourceBundle.getText("detailPalletCreatedHandlingUnit", [sHandlingUnit || oResourceBundle.getText("detailValueNotAvailable")])
            });
            this.byId("palletCreatedDialog").open();
        },

        onPalletCreatedClose: function () {
            this.byId("palletCreatedDialog").close();
        },

        _refreshProductionOrder: function () {
            var oBinding = this.getView().getElementBinding("productionOrder");
            if (!oBinding) {
                return;
            }
            oBinding.refresh(true);
        },

        onNavBack: function () {
            this.getOwnerComponent().getRouter().navTo("main");
        },

        onPackagingMaterialValueHelpRequest: function (oEvent) {
            var oRowContext = oEvent.getSource().getBindingContext("lineeItems");
            if (!oRowContext) {
                return;
            }

            this._oPackagingMaterialValueHelpRowContext = oRowContext;
            this.byId("packagingMaterialValueHelpSearch").setValue("");
            this._loadPackagingMaterialValueHelp("");
            this.byId("packagingMaterialValueHelpDialog").open();
        },

        onPackagingMaterialValueHelpSearch: function (oEvent) {
            var sValue = oEvent.getParameter("newValue");
            if (sValue === undefined) {
                sValue = oEvent.getParameter("query") || "";
            }
            this._loadPackagingMaterialValueHelp(sValue);
        },

        _loadPackagingMaterialValueHelp: function (sValue) {
            var oProductListModel = this.getView().getModel("productList");
            var that = this;
            var iRequestId = (this._iPackagingMaterialValueHelpRequestId || 0) + 1;
            this._iPackagingMaterialValueHelpRequestId = iRequestId;

            // Con la ricerca vuota non si mostra nulla (niente lista completa dei prodotti);
            // l'incremento di iRequestId sopra scarta anche eventuali risposte ancora in arrivo.
            var sQuery = (sValue || "").trim();
            oProductListModel.setProperty("/query", sQuery);
            if (!sQuery) {
                oProductListModel.setProperty("/items", []);
                return;
            }

            this._searchPackagingMaterials(sQuery).then(function (aItems) {
                if (that._iPackagingMaterialValueHelpRequestId === iRequestId) {
                    oProductListModel.setProperty("/items", aItems);
                }
            }).catch(function (oError) {
                if (that._iPackagingMaterialValueHelpRequestId === iRequestId) {
                    if (!SessionExpiredHandler.isSessionExpired()) {
                        MessageToast.show(oError.message || getText("detailErrorLoadingPackagingMaterials"));
                    }
                }
            });
        },

        _searchPackagingMaterials: function (sValue) {
            var that = this;
            // Ricerca "contiene" (es. "big" trova PMBIGBAG); i codici prodotto in S/4 sono in
            // maiuscolo e il confronto OData è case-sensitive, quindi si cerca in maiuscolo.
            var sSearch = (sValue || "").trim().toUpperCase();
            var sFilterClause = sSearch ? "substringof('" + sSearch.replace(/'/g, "''") + "',Product)" : "";
            var sUrl = PRODUCT_SERVICE_URL
                + (sFilterClause ? "?$filter=" + encodeURIComponent(sFilterClause) + "&" : "?")
                + "$select=Product,HandlingUnitType"
                + "&$orderby=Product"
                + "&$top=5000";

            // Le descrizioni si leggono con lo stesso filtro dei prodotti (non con una OR su
            // tutti i codici trovati, che con migliaia di prodotti rende l'URL troppo lungo),
            // quindi le due chiamate partono in parallelo.
            var pDescriptionMap = this._fetchProductDescriptionsMap(sFilterClause).catch(function () {
                return {};
            });

            return fetch(sUrl, { headers: { Accept: "application/json" } }).then(function (oResponse) {
                if (!oResponse.ok) {
                    throw new Error(oResponse.status + " " + oResponse.statusText);
                }
                return oResponse.json();
            }).then(function (oData) {
                var aResults = (oData.d && oData.d.results) || oData.value || [];
                if (aResults.length === 0) {
                    return [];
                }

                return pDescriptionMap.then(function (oDescriptionMap) {
                    return aResults.map(function (oEntry) {
                        return {
                            key: oEntry.Product,
                            text: oEntry.Product,
                            huType: oEntry.HandlingUnitType,
                            description: oDescriptionMap[oEntry.Product] || ""
                        };
                    });
                });
            });
        },

        // Descrizioni dei prodotti che soddisfano sProductFilterClause, lo stesso filtro su
        // Product usato per A_Product ("" = tutti i prodotti). Non si filtra per lingua: molti
        // prodotti hanno la descrizione solo in alcune lingue, quindi per ogni prodotto si
        // sceglie lingua dell'app, poi inglese, poi la prima lingua trovata. Il $top è più
        // alto di quello di A_Product perché ogni prodotto ha una riga per lingua.
        _fetchProductDescriptionsMap: function (sProductFilterClause) {
            var sAppLanguage = UserLanguage.getIsoLanguage();
            var getLanguageRank = function (sLanguage) {
                var sUpperLanguage = String(sLanguage || "").toUpperCase();
                if (sUpperLanguage === sAppLanguage) {
                    return 0;
                }
                return sUpperLanguage === "EN" ? 1 : 2;
            };
            var sUrl = PRODUCT_DESCRIPTION_URL
                + (sProductFilterClause ? "?$filter=" + encodeURIComponent(sProductFilterClause) + "&" : "?")
                + "$select=Product,Language,ProductDescription"
                + "&$orderby=Product"
                + "&$top=15000";

            return fetch(sUrl, { headers: { Accept: "application/json" } }).then(function (oResponse) {
                if (!oResponse.ok) {
                    throw new Error(oResponse.status + " " + oResponse.statusText);
                }
                return oResponse.json();
            }).then(function (oData) {
                var aResults = (oData.d && oData.d.results) || oData.value || [];
                var oRankByProduct = {};
                return aResults.reduce(function (oMap, oEntry) {
                    if (!oEntry.ProductDescription) {
                        return oMap;
                    }
                    var iRank = getLanguageRank(oEntry.Language);
                    if (!(oEntry.Product in oRankByProduct) || iRank < oRankByProduct[oEntry.Product]) {
                        oMap[oEntry.Product] = oEntry.ProductDescription;
                        oRankByProduct[oEntry.Product] = iRank;
                    }
                    return oMap;
                }, {});
            });
        },

        onPackagingMaterialValueHelpItemPress: function (oEvent) {
            var oProductContext = oEvent.getSource().getBindingContext("productList");
            this._applyPackagingMaterialSelection(oProductContext, this._oPackagingMaterialValueHelpRowContext);
            this.byId("packagingMaterialValueHelpDialog").close();
        },

        onLineePackagingMaterialSuggest: function (oEvent) {
            var oRowContext = oEvent.getSource().getBindingContext("lineeItems");
            if (!oRowContext) {
                return;
            }
            this._oPackagingMaterialValueHelpRowContext = oRowContext;

            var sValue = oEvent.getParameter("suggestValue") || "";
            if (sValue.length < 3) {
                this.getView().getModel("productList").setProperty("/items", []);
                return;
            }
            this._loadPackagingMaterialValueHelp(sValue);
        },

        onLineePackagingMaterialSuggestionItemSelected: function (oEvent) {
            var oSelectedItem = oEvent.getParameter("selectedItem");
            var oProductContext = oSelectedItem && oSelectedItem.getBindingContext("productList");
            this._applyPackagingMaterialSelection(oProductContext, this._oPackagingMaterialValueHelpRowContext);
        },

        _applyPackagingMaterialSelection: function (oProductContext, oRowContext) {
            if (!oRowContext) {
                return;
            }

            var sProduct = oProductContext ? oProductContext.getProperty("key") : "";
            var sHuType = oProductContext ? oProductContext.getProperty("huType") : "";

            var oLineeModel = this.getView().getModel("lineeItems");
            oLineeModel.setProperty(oRowContext.getPath() + "/PackagingMaterial", sProduct);
            oLineeModel.setProperty(oRowContext.getPath() + "/HuType", sHuType);
            this._updateConfirmButtonEnabled();

            this._fetchUnitOptionsForRow(sProduct, oRowContext);
            this._fetchHuTypeDescriptionForRow(sProduct, oRowContext);
        },

        onPackagingMaterialValueHelpClear: function () {
            var oRowContext = this._oPackagingMaterialValueHelpRowContext;
            if (oRowContext) {
                var oLineeModel = this.getView().getModel("lineeItems");
                oLineeModel.setProperty(oRowContext.getPath() + "/PackagingMaterial", "");
                oLineeModel.setProperty(oRowContext.getPath() + "/HuType", "");
                oLineeModel.setProperty(oRowContext.getPath() + "/HuTypeDescription", "");
                this._updateConfirmButtonEnabled();
            }

            this.byId("packagingMaterialValueHelpDialog").close();
        },

        onPackagingMaterialValueHelpClose: function () {
            this.byId("packagingMaterialValueHelpDialog").close();
        },

        _fetchHuTypeDescriptionForRow: function (sProduct, oRowContext) {
            var oLineeModel = this.getView().getModel("lineeItems");
            var sDescriptionPath = oRowContext.getPath() + "/HuTypeDescription";

            if (!sProduct) {
                oLineeModel.setProperty(sDescriptionPath, "");
                return;
            }

            var sEscapedProduct = sProduct.replace(/'/g, "''");
            var sUrl = PRODUCT_SERVICE_URL + "('" + sEscapedProduct + "')/to_Description?$select=ProductDescription";

            fetch(sUrl, { headers: { Accept: "application/json" } }).then(function (oResponse) {
                if (!oResponse.ok) {
                    throw new Error(oResponse.status + " " + oResponse.statusText);
                }
                return oResponse.json();
            }).then(function (oData) {
                var aResults = (oData.d && oData.d.results) || oData.value || [];
                oLineeModel.setProperty(sDescriptionPath, aResults.length > 0 ? aResults[0].ProductDescription : "");
            }).catch(function (oError) {
                if (!SessionExpiredHandler.isSessionExpired()) {
                    MessageToast.show(oError.message || getText("detailErrorLoadingHuDescription"));
                }
            });
        },

        _fetchUnitOptionsForRow: function (sProduct, oRowContext) {
            var oLineeModel = this.getView().getModel("lineeItems");
            var sUnitPath = oRowContext.getPath() + "/Unit";
            var sCurrentUnit = oLineeModel.getProperty(sUnitPath);

            if (!sProduct) {
                oLineeModel.setProperty(oRowContext.getPath() + "/UnitOptions", sCurrentUnit ? [{ key: sCurrentUnit, text: sCurrentUnit }] : []);
                return;
            }

            var sEscapedProduct = sProduct.replace(/'/g, "''");
            var sUrl = PRODUCT_SERVICE_URL + "('" + sEscapedProduct + "')/to_ProductUnitsOfMeasure?$select=AlternativeUnit";

            fetch(sUrl, { headers: { Accept: "application/json" } }).then(function (oResponse) {
                if (!oResponse.ok) {
                    throw new Error(oResponse.status + " " + oResponse.statusText);
                }
                return oResponse.json();
            }).then(function (oData) {
                var aResults = (oData.d && oData.d.results) || oData.value || [];
                var aOptions = aResults.map(function (oEntry) {
                    return { key: oEntry.AlternativeUnit, text: oEntry.AlternativeUnit };
                });

                if (sCurrentUnit && !aOptions.some(function (oOption) { return oOption.key === sCurrentUnit; })) {
                    aOptions.unshift({ key: sCurrentUnit, text: sCurrentUnit });
                }

                oLineeModel.setProperty(oRowContext.getPath() + "/UnitOptions", aOptions);
            }).catch(function (oError) {
                if (!SessionExpiredHandler.isSessionExpired()) {
                    MessageToast.show(oError.message || getText("detailErrorLoadingUnitOptions"));
                }
            });
        },

        formatMaterial: function (sMaterial, sDescription) {
            return sDescription ? sMaterial + " (" + sDescription + ")" : sMaterial;
        },

        formatOrderTitle: function (sManufacturingOrder, sBatch) {
            return sBatch ? sManufacturingOrder + " / " + sBatch : sManufacturingOrder;
        },

        formatPostingDate: function (oDate) {
            return oDate ? DateFormat.getDateInstance({ style: "medium" }).format(oDate) : "";
        }
    });
});
