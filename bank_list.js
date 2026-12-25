// ══════════════════════════════════════════
//   BANK LIST + IFSC PREFIX + UPI HANDLES
//   (Updated: Post Office → India Post Payment Bank,
//    UPI handles पूरे किए, validateUPI flexible)
// ══════════════════════════════════════════

const BANK_LIST = [
  { name: 'State Bank of India', ifsc: 'SBIN' },
  { name: 'State Bank of Hyderabad', ifsc: 'SBHY' },
  { name: 'State Bank of Patiala', ifsc: 'STBP' },
  { name: 'State Bank of Travancore', ifsc: 'SBTR' },
  { name: 'State Bank of Bikaner and Jaipur', ifsc: 'SBBJ' },
  { name: 'State Bank of Mysore', ifsc: 'SBMY' },
  { name: 'Punjab National Bank', ifsc: 'PUNB' },
  { name: 'Bank of Baroda', ifsc: 'BARB' },
  { name: 'Bank of India', ifsc: 'BKID' },
  { name: 'Bank of Maharashtra', ifsc: 'MAHB' },
  { name: 'Canara Bank', ifsc: 'CNRB' },
  { name: 'Central Bank of India', ifsc: 'CBIN' },
  { name: 'Indian Bank', ifsc: 'IDIB' },
  { name: 'Indian Overseas Bank', ifsc: 'IOBA' },
  { name: 'Union Bank of India', ifsc: 'UBIN' },
  { name: 'UCO Bank', ifsc: 'UCBA' },
  { name: 'Allahabad Bank', ifsc: 'ALLA' },
  { name: 'Andhra Bank', ifsc: 'ANDB' },
  { name: 'Corporation Bank', ifsc: 'CORP' },
  { name: 'Dena Bank', ifsc: 'BKDN' },
  { name: 'Oriental Bank of Commerce', ifsc: 'ORBC' },
  { name: 'Punjab and Sind Bank', ifsc: 'PSIB' },
  { name: 'Syndicate Bank', ifsc: 'SYNB' },
  { name: 'United Bank of India', ifsc: 'UTBI' },
  { name: 'Vijaya Bank', ifsc: 'VIJB' },
  { name: 'IDBI Bank', ifsc: 'IBKL' },
  { name: 'ICICI Bank', ifsc: 'ICIC' },
  { name: 'HDFC Bank', ifsc: 'HDFC' },
  { name: 'Axis Bank', ifsc: 'UTIB' },
  { name: 'Kotak Mahindra Bank', ifsc: 'KKBK' },
  { name: 'Yes Bank', ifsc: 'YESB' },
  { name: 'IndusInd Bank', ifsc: 'INDB' },
  { name: 'Federal Bank', ifsc: 'FDRL' },
  { name: 'South Indian Bank', ifsc: 'SIBL' },
  { name: 'Karnataka Bank', ifsc: 'KARB' },
  { name: 'Karur Vysya Bank', ifsc: 'KVBL' },
  { name: 'City Union Bank', ifsc: 'CIUB' },
  { name: 'Tamilnad Mercantile Bank', ifsc: 'TMBL' },
  { name: 'Dhanlaxmi Bank', ifsc: 'DLXB' },
  { name: 'Jammu & Kashmir Bank', ifsc: 'JAKA' },
  { name: 'Nainital Bank', ifsc: 'NTBL' },
  { name: 'RBL Bank', ifsc: 'RATN' },
  { name: 'Bandhan Bank', ifsc: 'BDBL' },
  { name: 'IDFC First Bank', ifsc: 'IDFB' },
  { name: 'AU Small Finance Bank', ifsc: 'AUBL' },
  { name: 'Equitas Small Finance Bank', ifsc: 'ESFB' },
  { name: 'Suryoday Small Finance Bank', ifsc: 'SURY' },
  { name: 'Utkarsh Small Finance Bank', ifsc: 'UTKS' },
  { name: 'Ujjivan Small Finance Bank', ifsc: 'UJVN' },
  { name: 'Fincare Small Finance Bank', ifsc: 'FINO' },
  { name: 'Jana Small Finance Bank', ifsc: 'JSFB' },
  { name: 'ESAF Small Finance Bank', ifsc: 'ESMF' },
  { name: 'Capital Small Finance Bank', ifsc: 'CLBL' },
  { name: 'SVC Bank', ifsc: 'SVCB' },
  { name: 'Suco Bank', ifsc: 'SUCO' },
  { name: 'DBS Bank', ifsc: 'DBSS' },
  { name: 'Standard Chartered Bank', ifsc: 'SCBL' },
  { name: 'HSBC Bank', ifsc: 'HSBC' },
  { name: 'Citibank', ifsc: 'CITI' },
  { name: 'Barclays Bank', ifsc: 'BARC' },
  { name: 'Deutsche Bank', ifsc: 'DEUT' },
  { name: 'India Post Payment Bank', ifsc: 'IPOS' },   // ✅ FIXED: Post Office → India Post Payment Bank
  { name: 'Airtel Payments Bank', ifsc: 'AIRP' },
  { name: 'Paytm Payments Bank', ifsc: 'PYTM' },
  { name: 'Fino Payments Bank', ifsc: 'FINO' },
  { name: 'Jio Payments Bank', ifsc: 'JIOP' },
  { name: 'NSDL Payments Bank', ifsc: 'NSPB' },
  { name: 'Aditya Birla Payments Bank', ifsc: 'ABPB' },
  { name: 'Baroda Uttar Pradesh Gramin Bank', ifsc: 'BARB' },
  { name: 'Baroda Rajasthan Kshetriya Gramin Bank', ifsc: 'BARB' },
  { name: 'Baroda Gujarat Gramin Bank', ifsc: 'BARB' },
  { name: 'Sarva UP Gramin Bank', ifsc: 'SBIN' },
  { name: 'Prathama UP Gramin Bank', ifsc: 'PRTH' },
  { name: 'Punjab Gramin Bank', ifsc: 'PUNB' },
  { name: 'Himachal Pradesh Gramin Bank', ifsc: 'HPGB' },
  { name: 'J&K Grameen Bank', ifsc: 'JAKA' },
  { name: 'Assam Gramin Vikash Bank', ifsc: 'ASGB' },
  { name: 'Assam Gramin Bikash Bank', ifsc: 'ASGB' },
  { name: 'Bangiya Gramin Vikash Bank', ifsc: 'BGVB' },
  { name: 'Chhattisgarh Rajya Gramin Bank', ifsc: 'CRGB' },
  { name: 'Jharkhand Rajya Gramin Bank', ifsc: 'JRKG' },
  { name: 'Karnataka Gramin Bank', ifsc: 'KVGB' },
  { name: 'Kerala Gramin Bank', ifsc: 'KLGB' },
  { name: 'Maharashtra Gramin Bank', ifsc: 'MAHG' },
  { name: 'Manipur Rural Bank', ifsc: 'MANI' },
  { name: 'Mizoram Co-operative Apex Bank', ifsc: 'MIZO' },
  { name: 'Paschim Banga Gramin Bank', ifsc: 'PGBK' },
  { name: 'Pragathi Krishna Gramin Bank', ifsc: 'PKGB' },
  { name: 'Saurashtra Gramin Bank', ifsc: 'SGRB' },
  { name: 'Telangana Grameena Bank', ifsc: 'TGBL' },
  { name: 'Tripura Gramin Bank', ifsc: 'TGBK' },
  { name: 'Uttarbanga Kshetriya Gramin Bank', ifsc: 'UBKG' },
  { name: 'Uttarakhand Gramin Bank', ifsc: 'UTGB' },
  { name: 'Uttar Bihar Gramin Bank', ifsc: 'UBGB' },
  { name: 'Vidharbha Konkan Gramin Bank', ifsc: 'VKGB' },
  { name: 'Abhyudaya Co-op Bank Ltd', ifsc: 'ABHY' },
  { name: 'Apna Sahakari Bank', ifsc: 'ASBL' },
  { name: 'Cosmos Co-operative Bank Ltd', ifsc: 'COSB' },
  { name: 'GS Mahanagar Co-Op Bank Ltd', ifsc: 'GMCB' },
  { name: 'Jalgaon Peoples Co-Op Bank', ifsc: 'JPCB' },
  { name: 'Janata Sahakari Bank Ltd', ifsc: 'JSBL' },
  { name: 'Kangra Central Co-operative Bank Ltd', ifsc: 'KCCB' },
  { name: 'NKGSB Co-operative Bank Ltd', ifsc: 'NKGS' },
  { name: 'Rajgurunagar Sahakari Bank', ifsc: 'RSBL' },
  { name: 'Rajkot Nagarik Sahakari Bank Ltd', ifsc: 'RNSB' },
  { name: 'Samarth Sahakari Bank Ltd', ifsc: 'SMBL' },
  { name: 'Shri Janata Sahakari Bank Ltd', ifsc: 'SJSB' },
  { name: 'The Gujarat State Co-operative Bank Ltd', ifsc: 'GSCB' },
  { name: 'The Meghalaya Co-operative Apex Bank', ifsc: 'MCAB' },
  { name: 'The Muslim Co-operative Bank', ifsc: 'MUSL' },
  { name: 'Vasai Vikas Sahakari Bank', ifsc: 'VVSB' },
  { name: 'Zila Sahakari Bank Ltd Bareilly', ifsc: 'ZSBL' },
  { name: 'The Gayatri Co-operative Urban Bank', ifsc: 'GCUB' },
  { name: 'Catholic Syrian Bank', ifsc: 'CSBK' },
  { name: 'Prime Co-operative Bank', ifsc: 'PMCB' },
  { name: 'New India Co-operative Bank', ifsc: 'NICB' },
  { name: 'Bharat Co-operative Bank', ifsc: 'BCBM' },
  { name: 'Chaitanya Godavari Grameena Bank', ifsc: 'CGGB' },
  { name: 'Dena Gujarat Gramin Bank', ifsc: 'DGBL' },
  { name: 'Suryoday Small Finance Bank Limited', ifsc: 'SURY' },
  { name: 'Federation Neo Bank Jupiter', ifsc: 'FDRL' },
  { name: 'Jupiter Federal Bank', ifsc: 'FDRL' },
  { name: 'North East Small Finance Bank', ifsc: 'NESF' },
  { name: 'SBM Bank India', ifsc: 'STCB' },
  { name: 'Daman', ifsc: 'DAMB' },
  { name: 'Kasikornbank', ifsc: 'KASB' },
  { name: 'HDFC Bank', ifsc: 'HDFC' }
];

// ✅ UPI Handles — सभी common + कुछ नए
const UPI_HANDLES = [
  'ybl', 'okaxis', 'oksbi', 'okhdfcbank', 'okicici',
  'paytm', 'apl', 'axl', 'ibl', 'upi', 'jio', 'airtel',
  'fbl', 'pockets', 'barodampay', 'kotak811', 'indus',
  'yapl', 'sliceaxis', 'naviaxis', 'fam', 'freecharge',
  'mobikwik', 'amazonpay', 'icici', 'hdfcbank', 'sbi',
  'axis', 'okbizaxis', 'payu', 'phonepe', 'gpay',
  'bhim', 'unionbank', 'idfcbank', 'dbs', 'rbl', 'yesbank',
  'hsbc', 'citi', 'baroda', 'pnb', 'canara', 'iob', 'central',
  'uco', 'indianbank', 'federal', 'southindian', 'karnataka',
  'tmb', 'cub', 'dhanlaxmi', 'jkb', 'nainital', 'oksbi',
  'kotak', 'xyz', 'aubank', 'equitas', 'fincare', 'jana',
  'suryoday', 'utkarsh', 'ujjivan', 'esaf', 'au', 'payzapp',
  'myicici', 'okhdfcbank', 'okicici', 'oksbi', 'okaxis',
  'ybl', 'paytm', 'apl', 'axl', 'ibl', 'upi',
  'phonepe', 'gpay', 'amazonpay', 'mobikwik', 'freecharge',
  'slice', 'navi', 'fam', 'pockets', 'indus', 'jkb',
  'barodampay', 'kotak811', 'unionbank', 'idfcbank',
  'dbs', 'rbl', 'yesbank', 'hsbc', 'citi', 'pnb', 'canara',
  'baroda', 'iob', 'central', 'uco', 'indianbank', 'federal',
  'southindian', 'karnataka', 'tmb', 'cub', 'dhanlaxmi',
  'nainital', 'aubank', 'equitas', 'fincare', 'jana',
  'suryoday', 'utkarsh', 'ujjivan', 'esaf', 'au', 'payzapp',
  'myicici'
];

// ══════════════════════════════════════════
//   VALIDATION FUNCTIONS
// ══════════════════════════════════════════

// ✅ IFSC Validation
function validateIFSC(bankName, ifsc) {
  if (!ifsc || typeof ifsc !== 'string') return false;
  const ifscUpper = ifsc.trim().toUpperCase();
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifscUpper)) return false;

  const bank = BANK_LIST.find(b => b.name.toLowerCase() === bankName.toLowerCase());
  if (!bank) return false;

  return ifscUpper.startsWith(bank.ifsc.toUpperCase());
}

// ✅ UPI Validation — flexible regex (min 1 char, case-insensitive)
function validateUPI(upiId) {
  if (!upiId || typeof upiId !== 'string') return false;
  const upi = upiId.trim().toLowerCase();
  // ✅ min 1 character before @, case-insensitive
  if (!/^[a-z0-9._-]{1,}@[a-z]{2,}$/.test(upi)) return false;
  const handle = upi.split('@')[1];
  return UPI_HANDLES.includes(handle);
}

function getBankList() {
  const seen = new Set();
  const list = [];
  for (const b of BANK_LIST) {
    if (!seen.has(b.name)) { seen.add(b.name); list.push(b); }
  }
  return list;
}

module.exports = { BANK_LIST, UPI_HANDLES, validateIFSC, validateUPI, getBankList };
