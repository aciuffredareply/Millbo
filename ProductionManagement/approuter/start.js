const AdmZip = require('adm-zip');
const path = require('path');
const fs = require('fs');

const zipPath = path.join(__dirname, 'resources', 'production-management.zip');
const destPath = path.join(__dirname, 'resources', 'productionmanagement');

if (fs.existsSync(zipPath)) {
  fs.rmSync(destPath, { recursive: true, force: true });
  fs.mkdirSync(destPath, { recursive: true });
  new AdmZip(zipPath).extractAllTo(destPath, true);
  console.log('Extracted UI5 resources to', destPath);
}

// Workcenter visibili all'utente, ricavati dai suoi business role S/4 (API SCIM, SAP_COM_0465).
// Un ruolo "ZBR_PM_WC_NAUTA40L_MILLBO" in SCIM diventa il gruppo "BROL_ZBR_PM_WC_NAUTA40L_MILLBO"
// -> workcenter NAUTA40L (il suffisso della società si scarta).
const SCIM_DESTINATION = 's4hana-scim';
const SCIM_USERS_PATH = '/sap/bc/http/sap/aps_iam_api_scim/Users';
const SCIM_PAGE_SIZE = 100;
const WORKCENTER_ROLE_PREFIX = 'BROL_ZBR_PM_WC_';
const WORKCENTER_ROLE_COMPANY_SUFFIXES = ['_MILLBO', '_CAIN'];

function getWorkcenterFromRole(sRole) {
  let sWorkcenter = sRole.toUpperCase().substring(WORKCENTER_ROLE_PREFIX.length);
  const sSuffix = WORKCENTER_ROLE_COMPANY_SUFFIXES.find((sCandidate) => sWorkcenter.endsWith(sCandidate));
  if (sSuffix) {
    sWorkcenter = sWorkcenter.substring(0, sWorkcenter.length - sSuffix.length);
  }
  return sWorkcenter;
}

function getDestinationServiceCredentials() {
  const oServices = JSON.parse(process.env.VCAP_SERVICES || '{}');
  const oDestinationService = (oServices.destination || [])[0];
  if (!oDestinationService) {
    throw new Error('Destination service not bound');
  }
  return oDestinationService.credentials;
}

async function getDestination(sName) {
  const oCredentials = getDestinationServiceCredentials();
  const oTokenResponse = await fetch(oCredentials.url + '/oauth/token', {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(oCredentials.clientid + ':' + oCredentials.clientsecret).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: 'grant_type=client_credentials&client_id=' + encodeURIComponent(oCredentials.clientid)
  });
  if (!oTokenResponse.ok) {
    throw new Error('Destination service token: ' + oTokenResponse.status);
  }
  const { access_token: sToken } = await oTokenResponse.json();

  const oDestinationResponse = await fetch(oCredentials.uri + '/destination-configuration/v1/destinations/' + encodeURIComponent(sName), {
    headers: { Authorization: 'Bearer ' + sToken }
  });
  if (!oDestinationResponse.ok) {
    throw new Error('Destination ' + sName + ': ' + oDestinationResponse.status);
  }
  return oDestinationResponse.json();
}

// L'utente è quello della sessione dell'approuter (token XSUAA tenuto lato server), non un
// parametro mandato dal browser: così ognuno può leggere solo i propri workcenter.
function getLoggedInUserEmail(req) {
  const oUser = req.user || (req.session && req.session.user) || {};
  const sAccessToken = oUser.token && oUser.token.accessToken;
  if (!sAccessToken) {
    return '';
  }
  const oPayload = JSON.parse(Buffer.from(sAccessToken.split('.')[1], 'base64').toString('utf8'));
  return oPayload.email || '';
}

async function fetchUserWorkcenters(sEmail) {
  const oDestination = await getDestination(SCIM_DESTINATION);
  const oConfiguration = oDestination.destinationConfiguration;
  const oAuthToken = (oDestination.authTokens || [])[0];
  const sAuthorization = oAuthToken && oAuthToken.http_header
    ? oAuthToken.http_header.value
    : 'Basic ' + Buffer.from(oConfiguration.User + ':' + oConfiguration.Password).toString('base64');

  const sUsersUrl = oConfiguration.URL.replace(/\/$/, '') + SCIM_USERS_PATH;
  const getUsers = async (sQuery) => {
    const oResponse = await fetch(sUsersUrl + '?' + sQuery, {
      headers: { Authorization: sAuthorization, Accept: 'application/scim+json' }
    });
    if (!oResponse.ok) {
      throw new Error('SCIM Users: ' + oResponse.status);
    }
    return oResponse.json();
  };

  const sFilter = 'emails.value eq "' + sEmail.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  let oUser = ((await getUsers('filter=' + encodeURIComponent(sFilter))).Resources || [])[0];

  // Il filtro SCIM di S/4 distingue maiuscole/minuscole, mentre l'email del token può arrivare
  // con un'altra capitalizzazione (es. "ita.prod.concetti@..." vs "Ita.Prod.Concetti@..."):
  // in quel caso si scorrono tutti gli utenti e si confronta l'email ignorando il case.
  if (!oUser) {
    const sEmailLower = sEmail.toLowerCase();
    const hasEmail = (oCandidate) => (oCandidate.emails || [])
      .some((oEmail) => String(oEmail.value || '').toLowerCase() === sEmailLower);
    let iStartIndex = 1;
    while (!oUser) {
      const oPage = await getUsers('startIndex=' + iStartIndex + '&count=' + SCIM_PAGE_SIZE);
      const aUsers = oPage.Resources || [];
      oUser = aUsers.find(hasEmail);
      iStartIndex += aUsers.length;
      if (aUsers.length === 0 || iStartIndex > (oPage.totalResults || 0)) {
        break;
      }
    }
  }

  const aGroups = (oUser || {}).groups || [];
  return aGroups
    .map((oGroup) => String(oGroup.value || ''))
    .filter((sRole) => sRole.toUpperCase().startsWith(WORKCENTER_ROLE_PREFIX))
    .map(getWorkcenterFromRole)
    .filter(Boolean);
}

const approuter = require('@sap/approuter')();

// Sonda lingua (webapp/util/UserLanguage.js): S/4 deve rispondere nella lingua impostata
// dall'utente (Language and Region), non in quella del browser, quindi non si inoltra
// l'Accept-Language.
approuter.beforeRequestHandler.use('/production_management/productionmanagement/s4user', (req, res, next) => {
  delete req.headers['accept-language'];
  next();
});

// Lista ordini (webapp/util/UserWorkcenters.js): { workcenters: [...] }, vuota se l'utente
// non ha business role ZBR_PM_WC_* (vede tutti gli ordini).
approuter.beforeRequestHandler.use('/production_management/productionmanagement/my-workcenters', async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  try {
    const sEmail = getLoggedInUserEmail(req);
    if (!sEmail) {
      res.statusCode = 401;
      res.end(JSON.stringify({ error: 'No logged-in user' }));
      return;
    }
    res.end(JSON.stringify({ workcenters: await fetchUserWorkcenters(sEmail) }));
  } catch (oError) {
    console.error('my-workcenters:', oError.message);
    res.statusCode = 502;
    res.end(JSON.stringify({ error: 'Workcenters not available' }));
  }
});

approuter.start();
