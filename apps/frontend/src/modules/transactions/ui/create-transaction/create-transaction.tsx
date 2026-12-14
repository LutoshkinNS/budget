import { useEffect, useRef, useState } from "react";

import { isApiError } from "@/common/api/api-error.ts";
import {
  reportAuthDiagnostic,
} from "@/common/api/diagnostics/auth-diagnostic-journal.ts";
import {
  reportTransactionCategorySelected,
  reportTransactionRequestBlocked,
} from "@/common/api/diagnostics/auth-diagnostic-observer.ts";
import { AccountAvatar } from "@/common/ui/account-avatar/AccountAvatar";
import { Input } from "@/common/ui/input/Input";
import { NumericKeyboard } from "@/common/ui/numeric-keyboard/ui/numeric-keyboard.tsx";
import { PendingRegion } from "@/common/ui/pending-region/pending-region.tsx";
import { CategoryPicker } from "@/modules/category-selection";
import { useCurrentAccountId, useMe } from "@/modules/user";

import { parseTransactionAmountInput } from "../../model/amount.ts";
import { useCreateTransaction } from "../../model/mutations/use-create-transaction.ts";
import type { TransactionType } from "../../model/queries/use-transactions.ts";

import s from "./create-transaction.module.css";

const IDS = {
  TRANSACTION: {
    DESCRIPTION: "description",
  },
} as const;

export function CreateTransaction() {
  const [amount, setAmount] = useState("0");
  const [description, setDescription] = useState("");
  const [type, setType] = useState<TransactionType>("expense");
  const [error, setError] = useState<string | null>(null);
  // Синхронный guard до первого await: повторное событие до rerender
  // создаёт один POST.
  const submitLockRef = useRef(false);

  const { createTransaction, isLoading: isSaving } = useCreateTransaction();
  const { data: me } = useMe();
  const currentAccountId = useCurrentAccountId();
  const currentAccount = me?.accounts.find((a) => a.id === currentAccountId);

  useEffect(() => {
    reportAuthDiagnostic("transaction_form_opened");
  }, []);

  const handleSubmit = async (selectedCategoryId: number) => {
    const requestContext = reportTransactionCategorySelected();
    if (submitLockRef.current) {
      reportTransactionRequestBlocked(requestContext, "submitting");
      return;
    }

    const amountValue = parseTransactionAmountInput(amount);

    submitLockRef.current = true;
    setError(null);
    try {
      await createTransaction(
        {
          amount: amountValue ?? Number.NaN,
          categoryId: selectedCategoryId,
          type,
          ...(!!description && { description }),
        },
        requestContext,
      );
      setAmount("0");
      setDescription("");
    } catch (cause) {
      // Ввод сохраняется: ошибку можно исправить и отправить повторно.
      if (!isApiError(cause)) {
        setError("Не удалось сохранить операцию, повторите попытку");
      }
    } finally {
      submitLockRef.current = false;
    }
  };

  return (
    <PendingRegion
      pending={isSaving}
      label="Сохраняем операцию"
      className={s.pendingRegion}
    >
      <div className={s.header}>
        <h3 className={s.title}>
          внести {type === "expense" ? "расход" : "доход"}
        </h3>
        {currentAccount && <AccountAvatar name={currentAccount.name} />}
      </div>
      <fieldset disabled={isSaving} className={s.form}>
        <div className={s.typeSwitch} role="group" aria-label="тип операции">
          <button
            className={type === "expense" ? s.typeSwitchActive : undefined}
            type="button"
            aria-pressed={type === "expense"}
            onClick={() => setType("expense")}
          >
            расход
          </button>
          <button
            className={type === "income" ? s.typeSwitchActive : undefined}
            type="button"
            aria-pressed={type === "income"}
            onClick={() => setType("income")}
          >
            доход
          </button>
        </div>
        <NumericKeyboard
          value={amount}
          onChange={(value) => {
            setAmount(value);
          }}
        />
        <div className={s.fields}>
          <Input
            variant="borderless"
            type="text"
            placeholder="добавить комментарий"
            id={IDS.TRANSACTION.DESCRIPTION}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            fullWidth={false}
          />
        </div>
        {error && (
          <p className={s.error} role="alert">
            {error}
          </p>
        )}
        <CategoryPicker
          className={s.categories}
          type={type}
          value={null}
          onChange={(id) => {
            if (id !== null) void handleSubmit(id);
          }}
        />
      </fieldset>
    </PendingRegion>
  );
}
