"""
Pre-defined stock universes for scanner filtering.

Lists reflect approximate compositions as of mid-2025.
Index rebalances occur quarterly; update these sets as needed.
"""

# ── Dow Jones Industrial Average (30 components) ──────────────────────────────
DOW_30: frozenset[str] = frozenset({
    "AAPL", "AMGN", "AMZN", "AXP", "BA",  "CAT", "CRM", "CSCO", "CVX", "DIS",
    "GS",   "HD",   "HON",  "IBM", "JNJ", "JPM", "KO",  "MCD",  "MMM", "MRK",
    "MSFT", "NKE",  "NVDA", "PG",  "SHW", "TRV", "UNH", "V",    "VZ",  "WMT",
})

# ── NASDAQ-100 (NDX – 100 largest non-financial NASDAQ companies) ─────────────
NASDAQ_100: frozenset[str] = frozenset({
    "AAPL", "ABNB", "ADBE", "ADI",  "ADP",  "ADSK", "AEP",  "AMAT", "AMD",  "AMGN",
    "AMZN", "ANSS", "APP",  "ARM",  "ASML", "AVGO", "AZN",  "BIIB", "BKNG", "BKR",
    "CCEP", "CDNS", "CDW",  "CEG",  "CMCSA","COST", "CPRT", "CRWD", "CSCO", "CTSH",
    "DDOG", "DLTR", "DXCM", "EA",   "EXC",  "FANG", "FAST", "FTNT", "GEHC", "GILD",
    "GOOG", "GOOGL","HON",  "IDXX", "INTC", "INTU", "ISRG", "KDP",  "KHC",  "KLAC",
    "LRCX", "LULU", "MAR",  "MDLZ", "MELI", "META", "MNST", "MRK",  "MRVL", "MSFT",
    "MU",   "NFLX", "NTAP", "NVDA", "NXPI", "ODFL", "ON",   "ORLY", "PANW", "PAYX",
    "PCAR", "PDD",  "PEP",  "PLTR", "PYPL", "QCOM", "REGN", "ROP",  "ROST", "SBUX",
    "SMCI", "SNPS", "TEAM", "TMUS", "TSLA", "TTD",  "TTWO", "TXN",  "VRSK", "VRTX",
    "WBD",  "WDAY", "XEL",  "ZS",
})

# ── S&P 500 (approximate current composition) ─────────────────────────────────
SP500: frozenset[str] = frozenset({
    # Information Technology
    "AAPL", "MSFT", "NVDA", "AVGO", "ORCL", "CRM", "ACN",  "CSCO", "ADBE", "AMD",
    "TXN",  "INTU", "IBM",  "AMAT", "QCOM", "MU",  "KLAC", "LRCX", "SNPS", "CDNS",
    "ANSS", "ADI",  "MCHP", "TEL",  "GLW",  "STX", "WDC",  "NTAP", "HPQ",  "HPE",
    "CTSH", "IT",   "CDW",  "EPAM", "FFIV", "AKAM","GEN",  "JNPR", "PTC",  "TDY",
    "ZBRA", "ENPH", "FSLR", "SWKS", "KEYS", "TRMB","MPWR", "GDDY", "PAYC", "NOW",
    "PANW", "CRWD", "FTNT", "OKTA", "ZS",   "DDOG","TEAM", "WDAY", "SNOW", "PLTR",

    # Communication Services
    "META", "GOOGL","GOOG", "NFLX", "DIS",  "CMCSA","T",   "VZ",   "TMUS", "CHTR",
    "WBD",  "PARA", "FOX",  "FOXA", "OMC",  "IPG",  "EA",  "TTWO", "ATVI", "LYV",
    "ZM",   "MTCH", "IAC",  "SNAP", "PINS", "RDDT",

    # Consumer Discretionary
    "AMZN", "TSLA", "HD",   "MCD",  "NKE",  "LOW",  "SBUX", "TJX", "BKNG", "MAR",
    "HLT",  "GM",   "F",    "ORLY", "AZO",  "ROST", "LULU", "CMG", "YUM",  "DHI",
    "LEN",  "PHM",  "NVR",  "TOL",  "POOL", "APTV", "GRMN", "EBAY","ETSY", "W",
    "BBY",  "DPZ",  "DKNG", "MGM",  "CZR",  "WYNN", "LVS",  "RCL", "CCL",  "NCLH",
    "HAS",  "MAT",  "DECK", "VFC",  "PVH",  "RL",   "TPR",  "CPRI","ANF",  "AEO",

    # Consumer Staples
    "WMT",  "COST", "PG",   "KO",   "PEP",  "PM",   "MO",   "MDLZ","CL",   "KHC",
    "GIS",  "K",    "CAG",  "SJM",  "MKC",  "HRL",  "CPB",  "MNST","KDP",  "STZ",
    "TAP",  "BF.B", "HSY",  "TROW", "EL",   "CHD",  "CLX",  "SPB", "COTY", "HELE",
    "USFD", "SYY",  "KR",   "ACI",  "WBA",  "CVS",  "RAD",  "DLTR","DG",   "FIVE",

    # Health Care
    "UNH",  "JNJ",  "LLY",  "ABBV", "MRK",  "TMO",  "ABT",  "DHR", "AMGN", "ISRG",
    "BSX",  "EW",   "MDT",  "SYK",  "BDX",  "ZBH",  "DXCM", "IDXX","VRTX", "REGN",
    "BIIB", "GILD", "MRNA", "GEHC", "HCA",  "CNC",  "CI",   "ELV", "HUM",  "MOH",
    "HOLX", "BAX",  "RMD",  "IQV",  "IQVIA","MTD",  "WAT",  "A",   "PKI",  "GH",
    "VEEV", "NVCR", "RARE", "SRPT", "ALNY", "INCY", "EXAS", "NTRA","CELH", "HALO",

    # Financials
    "BRK.B","JPM",  "BAC",  "WFC",  "GS",   "MS",   "C",    "AXP", "BK",   "STT",
    "SCHW", "SPGI", "MCO",  "ICE",  "CME",  "NDAQ", "CBOE", "V",   "MA",   "PYPL",
    "COF",  "SYF",  "DFS",  "AMP",  "LNC",  "PRU",  "MET",  "AFL", "ALL",  "TRV",
    "CB",   "HIG",  "AIG",  "MMC",  "AON",  "MFC",  "CINF", "L",   "GL",   "WRB",
    "RE",   "EVR",  "LAZ",  "GWO",  "USB",  "PNC",  "TFC",  "MTB", "KEY",  "CFG",
    "HBAN", "RF",   "FRC",  "SIVB", "ZION", "CMA",  "FHN",  "SNV", "WAL",  "WTFC",

    # Industrials
    "CAT",  "DE",   "HON",  "UPS",  "RTX",  "BA",   "LMT",  "NOC", "GD",   "GE",
    "EMR",  "ETN",  "PH",   "AME",  "ITW",  "ROK",  "DOV",  "XYL", "OTIS", "CARR",
    "TT",   "JCI",  "LII",  "MAS",  "FLR",  "PWR",  "STLD", "NUE", "RS",   "VMC",
    "MLM",  "SWK",  "SNA",  "GWW",  "FAST", "EXPD", "CH",   "JBHT","CSX",  "UNP",
    "NSC",  "DAL",  "UAL",  "LUV",  "AAL",  "ALK",  "JBLU", "SAVE","FDX",  "ODFL",
    "CHRW", "HUBG", "R",    "URI",  "GNRC", "PCAR", "WM",   "RSG", "CWST", "GFL",

    # Energy
    "XOM",  "CVX",  "COP",  "EOG",  "SLB",  "MPC",  "VLO",  "PSX", "PXD",  "OXY",
    "DVN",  "FANG", "APA",  "HAL",  "BKR",  "NOV",  "FTI",  "HES", "MRO",  "EQT",
    "RRC",  "AR",   "CTRA", "MTDR", "VTLE",  "DINO", "KMI",  "OKE", "WMB",  "ET",
    "EPD",  "MMP",  "TRGP", "LNG",  "NFG",

    # Utilities
    "NEE",  "DUK",  "SO",   "D",    "AEP",  "EXC",  "XEL",  "WEC", "ES",   "PEG",
    "FE",   "EIX",  "PPL",  "CMS",  "NI",   "EVRG", "OGE",  "POR", "AWK",  "SRE",
    "PCG",  "ED",   "ETR",  "CNP",  "AES",  "CEG",  "VST",  "NRG", "GEV",

    # Real Estate
    "PLD",  "AMT",  "EQIX", "CCI",  "SPG",  "O",    "WELL", "VTR", "SBAC", "DLR",
    "PSA",  "EQR",  "AVB",  "MAA",  "CPT",  "NMI",  "ARE",  "BXP", "SLG",  "HIW",
    "KIM",  "REG",  "FRT",  "NNN",  "STOR", "GLPI", "VICI", "MGP", "MPW",  "PEAK",
    "HST",  "RHP",  "SHO",  "PK",   "APLE", "INVH", "AMH",  "TRNO","EGP",  "FR",

    # Materials
    "LIN",  "APD",  "SHW",  "ECL",  "PPG",  "IFF",  "EMN",  "CC",  "OLN",  "HUN",
    "CE",   "LYB",  "MOS",  "NTR",  "CF",   "FMC",  "ALB",  "MP",  "RGLD", "WPM",
    "NEM",  "AEM",  "GOLD", "FCX",  "AA",   "NUE",  "STLD", "RS",  "CMC",  "ATI",
    "CLF",  "X",    "AMG",  "IP",   "PKG",  "SON",  "SEE",  "SLVM","BMS",  "TRN",
    "GWW",  "VMC",  "MLM",
})

# ── Registry ──────────────────────────────────────────────────────────────────
UNIVERSES: dict[str, frozenset[str]] = {
    "dow30":     DOW_30,
    "nasdaq100": NASDAQ_100,
    "sp500":     SP500,
}

UNIVERSE_LABELS: dict[str, str] = {
    "dow30":     "Dow 30",
    "nasdaq100": "NASDAQ 100",
    "sp500":     "S&P 500",
}
