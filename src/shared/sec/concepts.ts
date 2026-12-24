// Which us-gaap and ifrs-full tags stand for which company figure, in order of preference. Tags the test firms do not use come
// from knowledge of the taxonomies; the benches (plan 2-1 task 4, plan 2-2 task 2) measure and correct them.
import { msg } from '../i18n.ts'

export type Taxonomy = 'us-gaap' | 'ifrs-full'

export type Concept =
  | 'revenue' | 'costOfRevenue' | 'grossProfit' | 'operatingIncome' | 'netIncome' | 'pretaxIncome' | 'taxExpense'
  | 'interestExpense' | 'cfo' | 'capex' | 'da' | 'sga' | 'receivables' | 'currentAssets' | 'currentLiabilities'
  | 'assets' | 'liabilities' | 'longTermDebt' | 'shortTermDebt' | 'equity' | 'retainedEarnings' | 'cash'
  | 'securities' | 'ppe' | 'depreciation' | 'shares' | 'dilutedShares' | 'dividendsPaid' | 'buybacks' | 'sbc' | 'dividendPerShare' | 'epsDiluted'

export type TagDef = { tag: string; kind: 'exact' | 'substitute'; meaning?: string }
export type Recipe = { plus: string[]; minus?: string[]; meaning?: string }
/** Recipes in order of preference. `plus` and `minus` tags must all be present for the same period. */
export type ConceptDef = { tags: TagDef[]; composed?: Recipe[] }

const ex = (tag: string): TagDef => ({ tag, kind: 'exact' })
const sub = (tag: string, meaning: string): TagDef => ({ tag, kind: 'substitute', meaning })

/** Figures that are a state on one day; all others are flows over a period. */
export const STOCKS: ReadonlySet<Concept> = new Set<Concept>([
  'receivables', 'currentAssets', 'currentLiabilities', 'assets', 'liabilities', 'longTermDebt', 'shortTermDebt',
  'equity', 'retainedEarnings', 'cash', 'securities', 'ppe', 'shares'
])

const PRETAX = [
  'IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest',
  'IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments'
]

const GAAP: Record<Concept, ConceptDef> = {
  revenue: {
    tags: [
      ex('Revenues'), ex('RevenueFromContractWithCustomerExcludingAssessedTax'),
      ex('RevenueFromContractWithCustomerIncludingAssessedTax'), ex('SalesRevenueNet'),
      ex('RegulatedAndUnregulatedOperatingRevenue'), // utilities such as XEL report their total only under this tag
      sub('SalesRevenueGoodsNet', msg('nur Warenumsatz'))
    ]
  },
  costOfRevenue: {
    tags: [ex('CostOfRevenue'), ex('CostOfGoodsAndServicesSold'), sub('CostOfGoodsSold', msg('nur Warenkosten')), sub('CostOfServices', msg('nur Dienstleistungen'))]
  },
  grossProfit: { tags: [ex('GrossProfit')] },
  operatingIncome: {
    tags: [ex('OperatingIncomeLoss')],
    // Pharma, oil and others report no operating income; interest income and other items stay in the figure (approximation).
    composed: [
      ...[['InterestExpense', msg('Gewinn vor Steuern plus Zinsaufwand')], ['InterestExpenseNonoperating', msg('Gewinn vor Steuern plus Zinsaufwand')],
        // Interest on debt only, or with other debt costs: a looser reading of "interest expense", so its own meaning.
        ['InterestExpenseDebt', msg('Gewinn vor Steuern plus Zinsen auf Schulden')], ['InterestAndDebtExpense', msg('Gewinn vor Steuern plus Schuldenzinsen und -kosten')]
      ].flatMap(([i, meaning]) => PRETAX.map((pre) => ({ plus: [pre, i], meaning })))
    ]
  },
  netIncome: { tags: [ex('NetIncomeLoss'), sub('ProfitLoss', msg('inkl. Anteile Dritter'))] },
  pretaxIncome: {
    tags: [
      ex('IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest'),
      ex('IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments')
    ]
  },
  taxExpense: { tags: [ex('IncomeTaxExpenseBenefit')] },
  interestExpense: {
    tags: [
      ex('InterestExpense'), ex('InterestExpenseNonoperating'), sub('InterestExpenseDebt', msg('nur Schuldzinsen')),
      sub('InterestAndDebtExpense', msg('inkl. weiterer Schuldenkosten'))
    ]
  },
  cfo: {
    tags: [
      ex('NetCashProvidedByUsedInOperatingActivities'),
      sub('NetCashProvidedByUsedInOperatingActivitiesContinuingOperations', msg('nur fortgeführte Geschäfte'))
    ]
  },
  capex: {
    tags: [
      ex('PaymentsToAcquirePropertyPlantAndEquipment'),
      sub('PaymentsToAcquireProductiveAssets', msg('Sachanlagen und andere Anlagen')),
      sub('PaymentsForCapitalImprovements', msg('nur Verbesserungen')),
      sub('PaymentsToAcquireOtherProductiveAssets', msg('nur sonstige Anlagen')),
      sub('PaymentsToAcquireOilAndGasPropertyAndEquipment', msg('nur Öl- und Gasanlagen')),
      sub('PaymentsToAcquireOtherPropertyPlantAndEquipment', msg('nur sonstige Sachanlagen')),
      sub('PaymentsForConstructionInProcess', msg('nur Anlagen im Bau')),
      sub('PaymentsForProceedsFromProductiveAssets', msg('abzüglich Verkäufe von Anlagen'))
    ]
  },
  da: {
    tags: [
      ex('DepreciationDepletionAndAmortization'), ex('DepreciationAndAmortization'),
      sub('DepreciationAmortizationAndAccretionNet', msg('inkl. Aufzinsung')),
      sub('Depreciation', msg('nur Abschreibung'))
    ]
  },
  sga: {
    tags: [ex('SellingGeneralAndAdministrativeExpense')],
    composed: [{ plus: ['GeneralAndAdministrativeExpense', 'SellingAndMarketingExpense'], meaning: msg('Verwaltung plus Vertrieb') }]
  },
  receivables: {
    tags: [
      ex('AccountsReceivableNetCurrent'), sub('ReceivablesNetCurrent', msg('alle Forderungen, nicht nur aus Lieferungen')),
      sub('AccountsNotesAndLoansReceivableNetCurrent', msg('inkl. Darlehen')), sub('AccountsReceivableNet', msg('Forderungen ohne Fristangabe'))
    ]
  },
  currentAssets: { tags: [ex('AssetsCurrent')] },
  currentLiabilities: { tags: [ex('LiabilitiesCurrent')] },
  assets: { tags: [ex('Assets')] },
  liabilities: {
    tags: [ex('Liabilities')],
    composed: [
      {
        plus: ['LiabilitiesAndStockholdersEquity'],
        minus: ['StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest'],
        meaning: msg('Bilanzsumme minus Eigenkapital')
      },
      // Without the total equity tag, minority interests end up in the liabilities.
      {
        plus: ['LiabilitiesAndStockholdersEquity'],
        minus: ['StockholdersEquity'],
        meaning: msg('Bilanzsumme minus Eigenkapital, Anteile Dritter als Schulden')
      }
    ]
  },
  longTermDebt: {
    tags: [
      ex('LongTermDebtNoncurrent'), sub('LongTermDebt', msg('inkl. kurzfristiger Teil')),
      sub('LongTermDebtAndCapitalLeaseObligations', msg('inkl. Leasing')), sub('LongTermNotesPayable', msg('nur Schuldscheine')),
      sub('ConvertibleDebtNoncurrent', msg('nur Wandelanleihen'))
    ]
  },
  shortTermDebt: {
    tags: [
      ex('DebtCurrent'), sub('ShortTermBorrowings', msg('nur kurzfristige Kredite')),
      sub('LongTermDebtCurrent', msg('nur kurzfristiger Teil langer Schulden')), sub('CommercialPaper', msg('nur Commercial Paper'))
    ],
    // Two items on the balance sheet (11 of 64 firms measured, e.g. Apple, Walmart); the borrowings hold the commercial paper.
    composed: [
      { plus: ['ShortTermBorrowings', 'LongTermDebtCurrent'], meaning: msg('kurzfristige Kredite plus kurzfristiger Teil langer Schulden') },
      { plus: ['CommercialPaper', 'LongTermDebtCurrent'], meaning: msg('Commercial Paper plus kurzfristiger Teil langer Schulden') }
    ]
  },
  equity: {
    tags: [ex('StockholdersEquity'), sub('StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest', msg('inkl. Anteile Dritter'))]
  },
  retainedEarnings: { tags: [ex('RetainedEarningsAccumulatedDeficit')] },
  cash: {
    tags: [
      ex('CashAndCashEquivalentsAtCarryingValue'),
      sub('CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents', msg('inkl. gebundenes Geld'))
    ]
  },
  securities: {
    tags: [
      ex('MarketableSecuritiesCurrent'), ex('ShortTermInvestments'), ex('AvailableForSaleSecuritiesDebtSecuritiesCurrent'),
      sub('MarketableSecurities', msg('inkl. langfristige Wertpapiere'))
    ]
  },
  ppe: {
    tags: [
      ex('PropertyPlantAndEquipmentNet'),
      sub('PropertyPlantAndEquipmentAndFinanceLeaseRightOfUseAssetAfterAccumulatedDepreciationAndAmortization', msg('inkl. Leasing'))
    ]
  },
  // Beneish's depreciation index uses depreciation alone; depreciation and amortization is the stand-in.
  depreciation: {
    tags: [
      ex('Depreciation'), sub('DepreciationDepletionAndAmortization', msg('Abschreibung inkl. Amortisation')),
      sub('DepreciationAndAmortization', msg('Abschreibung inkl. Amortisation')), sub('DepreciationAmortizationAndAccretionNet', msg('inkl. Aufzinsung'))
    ]
  },
  shares: { tags: [ex('EntityCommonStockSharesOutstanding')] },
  dilutedShares: { tags: [ex('WeightedAverageNumberOfDilutedSharesOutstanding')] },
  dividendsPaid: {
    tags: [ex('PaymentsOfDividends'), sub('PaymentsOfDividendsCommonStock', msg('nur Stammaktien')), sub('PaymentsOfOrdinaryDividends', msg('nur Stammaktien'))]
  },
  buybacks: { tags: [ex('PaymentsForRepurchaseOfCommonStock')] },
  sbc: { tags: [ex('ShareBasedCompensation'), sub('AllocatedShareBasedCompensationExpense', msg('nur verteilter Aufwand'))] },
  dividendPerShare: { tags: [ex('CommonStockDividendsPerShareDeclared'), ex('CommonStockDividendsPerShareCashPaid')] },
  epsDiluted: { tags: [ex('EarningsPerShareDiluted')] }
}

/** Revenue of a lender or insurer (us-gaap): its total or nothing, the first tag before the second. */
export const LENDER_REVENUE: ConceptDef = { tags: [ex('Revenues'), ex('RevenuesNetOfInterestExpense')] }
/** Other finance firms (exchanges, asset managers, REITs): the same two first, then the general tags, as some report their total there (Nasdaq, Host). */
export const MARKET_REVENUE: ConceptDef = { tags: [...LENDER_REVENUE.tags, ...GAAP.revenue.tags.slice(1)] }
/** For a lender or insurer only its fees, a part of the revenue (M&T: 1.5 of 9.6 billion). */
export const CONTRACT_REVENUE: readonly string[] = ['RevenueFromContractWithCustomerExcludingAssessedTax', 'RevenueFromContractWithCustomerIncludingAssessedTax']

/** Total debt (current + non-current), in the order they are trusted; used to see whether LongTermDebt holds the current part. */
const GAAP_TOTAL_DEBT: readonly string[] = [
  'LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities', 'DebtLongtermAndShorttermCombinedAmount', 'DebtAndCapitalLeaseObligations', 'DebtInstrumentCarryingAmount'
]

/** Debt of any kind: if none of these has a value at a year end (and no interest), the firm is taken as debt-free. */
const GAAP_DEBT: readonly string[] = [
  'LongTermDebtNoncurrent', 'LongTermDebt', 'LongTermDebtAndCapitalLeaseObligations', 'LongTermNotesPayable', 'ConvertibleDebtNoncurrent', 'DebtCurrent',
  'ShortTermBorrowings', 'LongTermDebtCurrent', 'CommercialPaper', 'DebtInstrumentCarryingAmount', 'DebtLongtermAndShorttermCombinedAmount',
  'DebtAndCapitalLeaseObligations', 'LongTermDebtAndCapitalLeaseObligationsCurrent', 'LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities',
  'NotesPayable', 'NotesPayableCurrent', 'NotesPayableNoncurrent', 'NotesAndLoansPayable', 'NotesAndLoansPayableCurrent', 'NotesAndLoansPayableNoncurrent',
  'OtherNotesPayable', 'OtherNotesPayableCurrent', 'OtherLongTermDebt', 'OtherLoansPayable', 'LoansPayable', 'LoansPayableCurrent', 'LoansPayableNoncurrent',
  'LongTermLoansPayable', 'LongTermLineOfCredit', 'LineOfCredit', 'LineOfCreditFacilityAmountOutstanding', 'ShortTermBankLoansAndNotesPayable',
  'FinanceLeaseLiability', 'FinanceLeaseLiabilityCurrent', 'FinanceLeaseLiabilityNoncurrent', 'CapitalLeaseObligations', 'CapitalLeaseObligationsCurrent',
  'CapitalLeaseObligationsNoncurrent', 'CapitalLeaseObligationsIncurred', 'SeniorNotes', 'SeniorNotesCurrent', 'SeniorNotesNoncurrent', 'MediumTermNotes',
  'ConvertibleNotesPayable', 'ConvertibleNotesPayableCurrent', 'ConvertibleDebt', 'ConvertibleDebtCurrent', 'ConvertibleLongTermNotesPayable',
  'SecuredDebt', 'UnsecuredDebt', 'SecuredLongTermDebt', 'UnsecuredLongTermDebt', 'SubordinatedDebt', 'SubordinatedLongTermDebt', 'JuniorSubordinatedNotes',
  'DebtInstrumentFaceAmount', 'BankOverdrafts', 'BridgeLoan'
]
const GAAP_INTEREST: readonly string[] = [
  'InterestExpense', 'InterestExpenseNonoperating', 'InterestExpenseDebt', 'InterestAndDebtExpense', 'InterestPaid', 'InterestPaidNet', 'InterestCostsIncurred',
  'InterestExpenseLongTermDebt', 'InterestExpenseRelatedParty'
]

// The ifrs-full names: provisional, from the probe of plan 2-2 (21 IFRS filers); the bench (plan 2-2, task 2) corrects them.
// IFRS filers report cash outflows (capex, dividends, buybacks) as positive amounts, as us-gaap filers do (SAP, SHEL, TSMC).
const IFRS: Record<Concept, ConceptDef> = {
  revenue: { tags: [ex('Revenue'), ex('RevenueFromContractsWithCustomers'), sub('RevenueFromSaleOfGoods', msg('nur Warenumsatz'))] },
  costOfRevenue: { tags: [ex('CostOfSales')] },
  grossProfit: { tags: [ex('GrossProfit')] },
  operatingIncome: {
    // RevenueAndOperatingIncome is a mixed tag and never used.
    tags: [ex('ProfitLossFromOperatingActivities')],
    composed: [
      { plus: ['ProfitLossBeforeTax', 'FinanceCosts'], meaning: msg('Gewinn vor Steuern plus Finanzierungskosten') },
      { plus: ['ProfitLossBeforeTax', 'InterestExpense'], meaning: msg('Gewinn vor Steuern plus Zinsaufwand') }
    ]
  },
  netIncome: {
    tags: [
      ex('ProfitLossAttributableToOwnersOfParent'),
      sub('ProfitLossAttributableToOrdinaryEquityHoldersOfParentEntity', msg('nur Stammaktionäre')), sub('ProfitLoss', msg('inkl. Anteile Dritter'))
    ]
  },
  pretaxIncome: { tags: [ex('ProfitLossBeforeTax')] },
  taxExpense: { tags: [ex('IncomeTaxExpenseContinuingOperations')] },
  interestExpense: {
    tags: [ex('InterestExpense'), sub('FinanceCosts', msg('inkl. weiterer Finanzierungskosten')), sub('InterestExpenseOnBorrowings', msg('nur Schuldzinsen'))]
  },
  cfo: {
    tags: [ex('CashFlowsFromUsedInOperatingActivities'), sub('CashFlowsFromUsedInOperatingActivitiesContinuingOperations', msg('nur fortgeführte Geschäfte'))]
  },
  capex: {
    tags: [
      ex('PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities'),
      sub('PurchaseOfPropertyPlantAndEquipmentIntangibleAssetsOtherThanGoodwillInvestmentPropertyAndOtherNoncurrentAssets', msg('inkl. immaterielle Werte')),
      sub('PurchaseOfIntangibleAssetsClassifiedAsInvestingActivities', msg('nur immaterielle Werte'))
    ]
  },
  da: {
    tags: [
      ex('DepreciationAndAmortisationExpense'), ex('AdjustmentsForDepreciationAndAmortisationExpense'),
      sub('AdjustmentsForDepreciationAndAmortisationExpenseAndImpairmentLossReversalOfImpairmentLossRecognisedInProfitOrLoss', msg('inkl. Wertminderungen')),
      sub('DepreciationAmortisationAndImpairmentLossReversalOfImpairmentLossRecognisedInProfitOrLoss', msg('inkl. Wertminderungen'))
    ]
  },
  sga: {
    tags: [ex('SellingGeneralAndAdministrativeExpense')],
    composed: [{ plus: ['AdministrativeExpense', 'DistributionCosts'], meaning: msg('Verwaltung plus Vertrieb') }]
  },
  receivables: { tags: [ex('CurrentTradeReceivables'), sub('TradeAndOtherCurrentReceivables', msg('inkl. sonstige Forderungen'))] },
  currentAssets: { tags: [ex('CurrentAssets')] },
  currentLiabilities: { tags: [ex('CurrentLiabilities')] },
  assets: { tags: [ex('Assets')] },
  liabilities: {
    tags: [ex('Liabilities')],
    composed: [
      { plus: ['EquityAndLiabilities'], minus: ['Equity'], meaning: msg('Bilanzsumme minus Eigenkapital') },
      { plus: ['EquityAndLiabilities'], minus: ['EquityAttributableToOwnersOfParent'], meaning: msg('Bilanzsumme minus Eigenkapital, Anteile Dritter als Schulden') }
    ]
  },
  // NoncurrentLeaseLiabilities holds leases only and is left out. BondsIssued is left out too: it is the bond total incl. the current
  // part at UL and NVO but only a part of the debt at SONY and RIO, so it can neither be used nor marked (bench plan 2-2 task 2).
  longTermDebt: {
    tags: [ex('LongtermBorrowings'), sub('Borrowings', msg('inkl. kurzfristiger Teil')), sub('NoncurrentPortionOfNoncurrentBondsIssued', msg('nur Anleihen'))]
  },
  shortTermDebt: {
    tags: [
      ex('CurrentBorrowingsAndCurrentPortionOfNoncurrentBorrowings'), sub('ShorttermBorrowings', msg('nur kurzfristige Kredite')),
      sub('CurrentPortionOfLongtermBorrowings', msg('nur kurzfristiger Teil langer Schulden'))
    ]
  },
  equity: { tags: [ex('EquityAttributableToOwnersOfParent'), sub('Equity', msg('inkl. Anteile Dritter'))] },
  retainedEarnings: { tags: [ex('RetainedEarnings')] },
  cash: { tags: [ex('CashAndCashEquivalents'), sub('Cash', msg('nur Bargeld und Bankguthaben'))] },
  // CurrentFinancialAssets is left out: at UL and DEO it is the IFRS 7 total incl. cash and receivables (final review I1).
  securities: {
    tags: [ex('CurrentInvestments'), sub('OtherCurrentFinancialAssets', msg('inkl. sonstige kurzfristige Finanzanlagen'))]
  },
  ppe: { tags: [ex('PropertyPlantAndEquipment'), sub('PropertyPlantAndEquipmentIncludingRightofuseAssets', msg('inkl. Nutzungsrechte'))] },
  // DepreciationRightofuseAssets covers right-of-use assets only and is left out.
  depreciation: {
    tags: [
      ex('DepreciationPropertyPlantAndEquipment'), ex('DepreciationExpense'), ex('AdjustmentsForDepreciationExpense'),
      sub('DepreciationAndAmortisationExpense', msg('Abschreibung inkl. Amortisation')),
      sub('AdjustmentsForDepreciationAndAmortisationExpense', msg('Abschreibung inkl. Amortisation')),
      sub('AdjustmentsForDepreciationAndAmortisationExpenseAndImpairmentLossReversalOfImpairmentLossRecognisedInProfitOrLoss', msg('inkl. Wertminderungen')),
      sub('DepreciationAmortisationAndImpairmentLossReversalOfImpairmentLossRecognisedInProfitOrLoss', msg('inkl. Wertminderungen'))
    ]
  },
  shares: { tags: [ex('EntityCommonStockSharesOutstanding')] },
  dilutedShares: { tags: [ex('AdjustedWeightedAverageShares'), sub('WeightedAverageShares', msg('unverwässert'))] },
  dividendsPaid: {
    tags: [
      ex('DividendsPaidClassifiedAsFinancingActivities'),
      sub('DividendsPaidToEquityHoldersOfParentClassifiedAsFinancingActivities', msg('nur an Aktionäre der Muttergesellschaft')),
      sub('DividendsPaid', msg('Ausschüttung laut Eigenkapitalveränderung'))
    ]
  },
  buybacks: { tags: [ex('PaymentsToAcquireOrRedeemEntitysShares'), ex('PurchaseOfTreasuryShares')] },
  sbc: { tags: [ex('AdjustmentsForSharebasedPayments'), sub('ExpenseFromSharebasedPaymentTransactionsWithEmployees', msg('nur Aufwand für Mitarbeiter'))] },
  dividendPerShare: { tags: [ex('DividendsPaidOrdinarySharesPerShare'), ex('DividendsRecognisedAsDistributionsToOwnersPerShare')] },
  epsDiluted: { tags: [ex('DilutedEarningsLossPerShare')] }
}

// Wide on purpose: a debt tag missing here makes a firm look debt-free, an extra one only leaves a gap.
// BondsIssued is no long-term debt figure (see longTermDebt) but it is debt, so it must keep a firm from looking debt-free.
const IFRS_DEBT: readonly string[] = [
  'LongtermBorrowings', 'Borrowings', 'NoncurrentPortionOfNoncurrentBondsIssued', 'BondsIssued', 'CurrentBorrowingsAndCurrentPortionOfNoncurrentBorrowings',
  'ShorttermBorrowings', 'CurrentPortionOfLongtermBorrowings', 'OtherBorrowings', 'NoncurrentPortionOfOtherNoncurrentBorrowings',
  'OtherCurrentBorrowingsAndCurrentPortionOfOtherNoncurrentBorrowings', 'LeaseLiabilities', 'NoncurrentLeaseLiabilities', 'CurrentLeaseLiabilities',
  'FinanceLeaseLiabilities', 'NoncurrentFinanceLeaseLiabilities', 'CurrentFinanceLeaseLiabilities', 'BankOverdraftsClassifiedAsCashEquivalents', 'DebtSecurities'
]
const IFRS_INTEREST: readonly string[] = [
  'InterestExpense', 'FinanceCosts', 'InterestExpenseOnBorrowings', 'InterestExpenseOnBonds', 'InterestExpenseOnBankLoansAndOverdrafts',
  'InterestExpenseOnLeaseLiabilities', 'InterestExpenseOnFinanceLeases', 'InterestPaidClassifiedAsOperatingActivities', 'InterestPaidClassifiedAsFinancingActivities'
]

export const CONCEPTS_BY: Record<Taxonomy, Record<Concept, ConceptDef>> = { 'us-gaap': GAAP, 'ifrs-full': IFRS }
export const CONCEPTS = CONCEPTS_BY['us-gaap']
export const DEBT_TAGS_BY: Record<Taxonomy, readonly string[]> = { 'us-gaap': GAAP_DEBT, 'ifrs-full': IFRS_DEBT }
export const INTEREST_TAGS_BY: Record<Taxonomy, readonly string[]> = { 'us-gaap': GAAP_INTEREST, 'ifrs-full': IFRS_INTEREST }
// IFRS Borrowings is the total by definition; only us-gaap LongTermDebt needs the check against a total.
export const TOTAL_DEBT_TAGS_BY: Record<Taxonomy, readonly string[]> = { 'us-gaap': GAAP_TOTAL_DEBT, 'ifrs-full': [] }

/** Read beside the IFRS cover count only, to see whether it includes the firm's own shares (normalize). */
export const IFRS_OWN_SHARES = { issued: 'NumberOfSharesIssued', inCirculation: 'NumberOfSharesOutstanding', held: 'TreasuryShares' } as const

const tagsOf = (tx: Taxonomy): ReadonlySet<string> => new Set([
  ...Object.values(CONCEPTS_BY[tx]).flatMap((d) => [...d.tags.map((x) => x.tag), ...(d.composed ?? []).flatMap((r) => [...r.plus, ...(r.minus ?? [])])]),
  ...DEBT_TAGS_BY[tx], ...INTEREST_TAGS_BY[tx], ...TOTAL_DEBT_TAGS_BY[tx], ...(tx === 'us-gaap' ? LENDER_REVENUE.tags.map((x) => x.tag) : Object.values(IFRS_OWN_SHARES))
])
const TAGS: Record<Taxonomy, ReadonlySet<string>> = { 'us-gaap': tagsOf('us-gaap'), 'ifrs-full': tagsOf('ifrs-full') }
/** Every tag the normalizer reads in one taxonomy, so the SEC download can drop the rest. */
export const conceptTags = (tx: Taxonomy): ReadonlySet<string> => TAGS[tx]
export const CONCEPT_TAGS = conceptTags('us-gaap')
