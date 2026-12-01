#![forbid(unsafe_code)]

mod cashflow;
mod comparison;
mod deposit;
mod loan;
mod money;

pub use cashflow::{CashEvent, Flow, Forecast, ForecastDay, forecast};
pub use comparison::{Comparison, ComparisonInput, Strategy, Variant, compare};
pub use deposit::{DepositTerms, DepositValue, InterestPayment, value_deposit};
pub use loan::{LoanKind, LoanPayment, LoanTerms, Prepayment, PrepaymentMode, loan_schedule};
pub use money::{CalculationError, Currency, Money};
