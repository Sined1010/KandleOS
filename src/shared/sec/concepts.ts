// Which us-gaap tags stand for which company figure, in order of preference. Tags the test firms do not use come
// from knowledge of us-gaap; the bench (plan 2-1, task 4) measures and corrects them.
import { msg } from '../i18n.ts'

export type Concept =
  | 'revenue' | 'costOfRevenue' | 'grossProfit' | 'operatingIncome' | 'netIncome' | 'pretaxIncome' | 'taxExpense'
  | 'interestExpense' | 'cfo' | 'capex' | 'da' | 'sga' | 'receivables' | 'currentAssets' | 'currentLiabilities'
  | 'assets' | 'liabilities' | 'longTermDebt' | 'shortTermDebt' | 'equity' | 'retainedEarnings' | 'cash'
  | 'securities' | 'ppe' | 'depreciation' | 'shares' | 'dilutedShares' | 'dividendsPaid' | 'buybacks' | 'sbc'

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

export const CONCEPTS: Record<Concept, ConceptDef> = {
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
  sbc: { tags: [ex('ShareBasedCompensation'), sub('AllocatedShareBasedCompensationExpense', msg('nur verteilter Aufwand'))] }
}

/** Total debt (current + non-current), in the order they are trusted; used to see whether LongTermDebt holds the current part. */
export const TOTAL_DEBT_TAGS: readonly string[] = [
  'LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities', 'DebtLongtermAndShorttermCombinedAmount', 'DebtAndCapitalLeaseObligations', 'DebtInstrumentCarryingAmount'
]

/** Debt of any kind: if none of these has a value at a year end (and no interest), the firm is taken as debt-free. */
export const DEBT_TAGS: readonly string[] = [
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
export const INTEREST_TAGS: readonly string[] = [
  'InterestExpense', 'InterestExpenseNonoperating', 'InterestExpenseDebt', 'InterestAndDebtExpense', 'InterestPaid', 'InterestPaidNet', 'InterestCostsIncurred',
  'InterestExpenseLongTermDebt', 'InterestExpenseRelatedParty'
]

/** Every tag the normalizer reads, so the SEC download can drop the rest. */
export const CONCEPT_TAGS: ReadonlySet<string> = new Set(
  [...Object.values(CONCEPTS).flatMap((d) => [...d.tags.map((x) => x.tag), ...(d.composed ?? []).flatMap((r) => [...r.plus, ...(r.minus ?? [])])]), ...DEBT_TAGS, ...INTEREST_TAGS]
)
