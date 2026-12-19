#![forbid(unsafe_code)]

mod bond;
mod bond_coverage;
mod bond_definition;
mod bond_income;
mod bond_mortgage;
mod bond_order;
mod bond_target;
mod cashflow;
mod combined_financing;
mod comparison;
mod credit_chain;
mod dated_loan;
mod dated_loan_state;
mod day_count;
mod deposit;
mod distributed_bank;
mod distributed_cash;
mod distributed_contributions;
mod distributed_forecast;
mod distributed_loan;
mod distributed_owner;
mod distributed_payment;
mod distributed_private;
mod distributed_refinance;
mod distributed_statement;
mod loan;
mod loan_balance;
mod loan_calendar;
mod loan_payoff;
mod loan_rates;
mod margin;
mod margin_scenario;
mod money;
mod monthly_strategy;
mod mortgage_loan;
mod ofz_inventory;
mod ofz_strategy;
mod portfolio;
mod portfolio_scenario;
mod saved_strategy;
mod savings;
mod statement_debt;
mod utility;

pub use bond::{BondFlow, BondInput, BondValuation, calculate_bond};
pub use bond_coverage::{
    BondCoverageCandidate, BondCoverageComparison, BondCoverageGoal, BondCoverageInput,
    BondCoveragePrice, BondCoverageResult, compare_bond_coverage,
    compare_bond_coverage_with_ratios, solve_bond_coverage,
};
pub use bond_definition::{
    BondCoupon, BondCouponInterval, BondDefinition, BondPayment, BondPaymentAmounts,
    BondPaymentOverride, BondPaymentSource, BondPurchaseInput, BondPurchasePreview, BondSchedule,
    BondScheduleRequest, BondScheduleTerms, BondScheduledPayment, build_bond_schedule,
    preview_bond_purchase,
};
pub use bond_income::{
    BondIncomeDay, BondIncomeDefinition, BondIncomeHolding, BondIncomeInput, BondIncomePosition,
    BondIncomeProjection, BondIncomeStatus, project_bond_income,
};
pub use bond_mortgage::{
    BondMortgageInput, BondMortgageIssue, BondMortgageWithholding, compare_bond_mortgage,
};
pub use bond_order::{BondOrder, BondOrderInput, BondOrderSize, calculate_bond_order};
pub use bond_target::{BondTargetInput, BondTargetResult, solve_bond_target};
pub use cashflow::{CashEvent, Flow, Forecast, ForecastDay, forecast};
pub use combined_financing::{
    FundingAllocation, FundingAllocationDay, FundingAllocationPayment, FundingAllocationResult,
    FundingAllocationStrategy, FundingAssetStress, FundingBasis, FundingBudget, FundingContract,
    FundingDay, FundingEvent, FundingEventKind, FundingFee, FundingInput, FundingMonth,
    FundingPayoffQuote, FundingPeriod, FundingPosition, FundingProjection, FundingRate,
    FundingRateShock, FundingRateStatus, FundingRateStressCurrency, FundingRefinance,
    FundingRefinanceChainResult, FundingRefinanceResult, FundingRefinanceStep,
    FundingRefinanceTarget, FundingSettledContract, FundingSettlement, FundingStrategyResult,
    FundingTotals, calculate_combined_financing, calculate_combined_refinance,
    calculate_funding_allocation, calculate_funding_asset_stress, calculate_funding_rate_stress,
    calculate_funding_strategy, calculate_refinance_chain,
};
pub use comparison::{Comparison, ComparisonInput, Strategy, Variant, compare};
pub use credit_chain::{
    CardBill, CardMinimum, ChainBalance, CreditChain, CreditChainInput, Installment,
    calculate_credit_chain,
};
pub use dated_loan::{
    DatedLoanPayment, DatedLoanPrepayment, DatedLoanSchedule, DatedLoanTerms,
    ScheduledLoanPrepayment, dated_loan_schedule,
};
pub use day_count::InterestDayCount;
pub use deposit::{DepositTerms, DepositValue, InterestPayment, value_deposit};
pub use distributed_bank::{
    DistributedBankCheck, DistributedBankCheckStatus, DistributedBankExpected,
    DistributedBankNextPayment, DistributedBankObservation, reconcile_distributed_bank,
};
pub use distributed_cash::{
    DistributedCashKind, DistributedCashMovement, DistributedCashPosition, DistributedCashResult,
    DistributedCashTerms, calculate_distributed_cash,
};
pub use distributed_contributions::{
    ContributionStatus, DistributedContribution, DistributedContributionPerson,
    DistributedContributionPlan, DistributedContributionReport, DistributedContributionRow,
    calculate_contribution_plan,
};
pub use distributed_forecast::{
    DistributedForecastComparison, DistributedForecastParticipant, DistributedForecastPlan,
    DistributedForecastPoint, DistributedForecastRequest, DistributedForecastScenario,
    DistributedForecastStep, compare_distributed_forecasts,
};
pub use distributed_loan::{
    DistributedLoanAllocation, DistributedLoanBalance, DistributedLoanPayment,
    DistributedLoanRefinancing, DistributedLoanResult, DistributedLoanShare, DistributedLoanTerms,
    calculate_distributed_loan,
};
pub use distributed_owner::{
    DistributedOwnerAdvance, DistributedOwnerClaim, DistributedOwnerReimbursement,
    DistributedOwnerResult, DistributedOwnerTerms, calculate_distributed_owner,
};
pub use distributed_payment::{
    DistributedParticipantFunding, DistributedPaymentPreview, DistributedPaymentRequest,
    preview_distributed_payment,
};
pub use distributed_private::{
    DistributedPrivateAgreement, DistributedPrivateInterestPayment, DistributedPrivateLot,
    DistributedPrivateParticipant, DistributedPrivateResult, DistributedPrivateTerms,
};
pub use distributed_refinance::{
    DistributedRatePreview, DistributedRatePreviewRequest, DistributedRefinanceParticipant,
    DistributedRefinancePreview, DistributedRefinanceRequest, DistributedRefinanceTransition,
    apply_distributed_refinance, preview_distributed_rate, preview_distributed_refinance,
};
pub use distributed_statement::{
    DistributedStatementPayment, MAX_STATEMENT_ROWS, statement_payment_candidates,
    validate_statement_id, validate_statement_payments,
};
pub use loan::{LoanKind, LoanPayment, LoanTerms, Prepayment, PrepaymentMode, loan_schedule};
pub use loan_balance::LoanPayoffPayment;
pub use loan_calendar::{
    AccrualCutoff, BusinessDayConvention, LoanPaymentCalendar, MonthlyAnchor, PaymentDayChange,
};
pub use loan_payoff::{LoanDatedPayment, LoanPayoff, LoanPayoffTerms, calculate_loan_payoff};
pub use loan_rates::LoanRateChange;
pub use money::{CalculationError, Currency, Money, allocate_balance, allocate_money};
pub use savings::{
    SavingsCredit, SavingsInput, SavingsMovement, SavingsPayment, SavingsRateChange, SavingsValue,
    calculate_savings, calculate_savings_from_ledger, calculate_savings_with_plans,
};
pub use statement_debt::{
    StatementDebtComparison, StatementDebtInput, StatementDebtPath, StatementDebtPoint,
    StatementDebtProjection, StatementDebtRate, StatementDebtStep, StatementGrace,
    StatementGraceReport, StatementMinimum, StatementMinimumReport, StatementMinimumRule,
    compare_statement_debt,
};
pub use utility::{UtilityCharge, UtilityInput, UtilityQuantity, calculate_utility};

pub use margin::{
    Charge, Collateral, DebtAt, MarginDay, MarginInput, MarginResult, MarginTariff, Tier,
    calculate_margin,
};
pub use margin_scenario::{
    MarginScenarioComparison, MarginScenarioDay, MarginScenarioInput, MarginScenarioMovement,
    MarginScenarioPath, MarginScenarioProjection, compare_margin_scenarios,
};
pub use ofz_inventory::{OfzFlow, OfzHolding, OfzIssue, OfzQuote, OfzReceipt, OfzTrade};
pub use ofz_strategy::{
    OfzBudgetChange, OfzStrategyInput, OfzStrategyKind, OfzStrategyPath, OfzStrategyResult,
    OfzStrategyRow, compare_ofz_strategies,
};
pub use portfolio::{
    Mark, PortfolioInput, PortfolioValue, PositionValue, Trade, TradeAccounting, TradeKind,
    calculate_portfolio, calculate_portfolio_draft, portfolio_trade_accounting,
};
pub use portfolio_scenario::{
    PortfolioScenarioCash, PortfolioScenarioComparison, PortfolioScenarioDelta,
    PortfolioScenarioInput, PortfolioScenarioPath, PortfolioScenarioProjection,
    compare_portfolio_scenarios,
};
pub use saved_strategy::{
    SavedAccountInput, SavedAccountScope, SavedSavingsCredit, SavedSavingsInput,
    SavedSavingsProjection, SavedStrategyInput, SavedStrategyResult, SavedTransfer, SavedVariant,
    compare_saved, compare_saved_accounts, compare_saved_alternatives,
};

mod strategy;
pub use strategy::{
    AllocationSearch, Candidate, CashLadder, Ladder, cash_ladder, search_allocations,
};

pub use monthly_strategy::{
    MonthlyStrategyChange, MonthlyStrategyInput, MonthlyStrategyKind, MonthlyStrategyPath,
    MonthlyStrategyResult, MonthlyStrategyRow, compare_monthly_strategies,
};
