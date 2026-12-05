import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

import { PendingRegion } from "@/common/ui/pending-region/pending-region.tsx";
import { SimpleError } from "@/common/ui/simple-error/SimpleError.tsx";
import {
  getCurrentAccountIdSnapshot,
  getCurrentUserIdSnapshot,
  getSessionContext,
  useCurrentAccountId,
} from "@/modules/user";

import { createCategoryFormDataSchema } from "../../model/schemas.ts";
import type {
  CategoryType,
  CreateCategoryFormData,
} from "../../model/types.ts";
import { useCreateCategory } from "../../model/use-create-category.ts";
import { CategoryIconPicker } from "../icon-picker/category-icon-picker.tsx";

import s from "./create-category.module.css";

const IDS = {
  NAME: "name",
} as const;

const FIELD_NAMES = {
  NAME: "name",
} as const;

type CreateCategoryProps = {
  type: CategoryType;
};

export function CreateCategoryForm({ type }: CreateCategoryProps) {
  const accountId = useCurrentAccountId();
  const queryClient = useQueryClient();
  const session = getSessionContext(queryClient);
  const { createCategory, isPending, errorMessage } = useCreateCategory();

  const [formState, setFormState] = useState<CreateCategoryFormData>({
    name: "",
    iconKey: null,
  });
  const submitting = useRef(false);
  const isMounted = useRef(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const pending = isPending || isSubmitting;
  const disabled = pending || accountId == null;

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  const validationResult = createCategoryFormDataSchema.safeParse(formState);
  const errors = validationResult.success
    ? undefined
    : z.flattenError(validationResult.error);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (disabled || submitting.current) return;

    const validationResult = createCategoryFormDataSchema.safeParse(formState);

    if (!validationResult.success) {
      return;
    }

    submitting.current = true;
    setIsSubmitting(true);
    const submittedAccountId = accountId;
    const actorId = session.getSnapshot().actorId;
    const sessionToken = session.captureRead();
    try {
      const category = await createCategory({ ...validationResult.data, type });
      if (
        category &&
        isMounted.current &&
        sessionToken !== null &&
        session.isCurrent(sessionToken) &&
        session.getSnapshot().actorId === actorId &&
        getCurrentUserIdSnapshot(queryClient) === actorId &&
        getCurrentAccountIdSnapshot(queryClient) === submittedAccountId
      ) {
        setFormState({ name: "", iconKey: null });
      }
    } catch {
      return;
    } finally {
      submitting.current = false;
      if (isMounted.current) setIsSubmitting(false);
    }
  };

  return (
    <PendingRegion pending={pending} label="Создаём категорию">
      <form onSubmit={handleSubmit} noValidate>
        <fieldset disabled={disabled} className={s.fieldset}>
          <legend>Создание новой категории</legend>
          {accountId == null && <p role="status">Счёт не выбран</p>}
          <p>
            <label htmlFor={IDS.NAME}>Наименование категории</label>
            <input
              type="text"
              name={FIELD_NAMES.NAME}
              id={IDS.NAME}
              value={formState.name}
              onChange={(e) =>
                setFormState((formState) => ({
                  ...formState,
                  name: e.target.value,
                }))
              }
            />
            <br />
            <span className={s.fieldError}>
              {errors?.fieldErrors.name || errors?.formErrors}
            </span>
          </p>
          <CategoryIconPicker
            value={formState.iconKey}
            onChange={(iconKey) =>
              setFormState((state) => ({ ...state, iconKey }))
            }
            disabled={pending}
          />
          {errorMessage && accountId != null && (
            <div role="alert">
              <SimpleError>Ошибка: {errorMessage}</SimpleError>
            </div>
          )}
          <button
            type="submit"
            disabled={disabled || !validationResult.success}
          >
            {pending ? "Создание..." : "Создать"}
          </button>
        </fieldset>
      </form>
    </PendingRegion>
  );
}
