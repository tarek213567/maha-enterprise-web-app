import type { Expense as BaseExpense, ExpenseCategory as BaseExpenseCategory, SectorType } from '../../electron/types';

export * from '../../electron/types';
export type ExpenseCategory = BaseExpenseCategory | 'GADDI';
export interface Expense extends Omit<BaseExpense, 'category'> {
  category: ExpenseCategory;
  account_id?: number | null;
}
export interface ExpenseAccount {
  id: number;
  name: string;
  phone: string;
  address: string;
  category: ExpenseCategory;
  sector: SectorType;
}
