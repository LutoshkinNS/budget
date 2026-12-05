import { useEffect, useId, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import type { CategoryDTO } from "@/common/api/generate/model";
import { PendingRegion } from "@/common/ui/pending-region/pending-region.tsx";
import { SimpleError } from "@/common/ui/simple-error/SimpleError";
import {
  getCurrentAccountIdSnapshot,
  getCurrentUserIdSnapshot,
  getSessionContext,
} from "@/modules/user";

import type { CategoryIconKey } from "../../../../model/category-icons.ts";
import {
  type CategoryUpdatedCallback,
  useUpdateCategory,
} from "../../model/use-update-category.ts";
import { CategoryIconPicker } from "../icon-picker/category-icon-picker.tsx";

import styles from "./category-editor.module.css";

interface CategoryEditorProps {
  category: CategoryDTO;
  onClose: () => void;
  onCategoryUpdated: CategoryUpdatedCallback;
}

export function CategoryEditor({
  category,
  onClose,
  onCategoryUpdated,
}: CategoryEditorProps) {
  const nameId = useId();
  const queryClient = useQueryClient();
  const session = getSessionContext(queryClient);
  const [name, setName] = useState(category.name);
  const [iconKey, setIconKey] = useState<CategoryIconKey | null>(
    category.iconKey,
  );
  const [inputError, setInputError] = useState<string>();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitting = useRef(false);
  const isMounted = useRef(false);
  const { mutateAsync, isPending, errorMessage } = useUpdateCategory({
    onCategoryUpdated,
  });
  const pending = isPending || isSubmitting;

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || submitting.current) return;
    if (!name.trim()) {
      setInputError("Наименование категории обязательно");
      return;
    }
    submitting.current = true;
    setIsSubmitting(true);
    setInputError(undefined);
    const accountId = getCurrentAccountIdSnapshot(queryClient);
    const actorId = session.getSnapshot().actorId;
    const sessionToken = session.captureRead();
    try {
      await mutateAsync({
        categoryId: category.id,
        data: { name: name.trim(), iconKey },
      });
      if (
        isMounted.current &&
        sessionToken !== null &&
        session.isCurrent(sessionToken) &&
        session.getSnapshot().actorId === actorId &&
        getCurrentUserIdSnapshot(queryClient) === actorId &&
        getCurrentAccountIdSnapshot(queryClient) === accountId
      ) {
        onClose();
      }
    } catch {
      return;
    } finally {
      submitting.current = false;
      if (isMounted.current) setIsSubmitting(false);
    }
  }

  return (
    <PendingRegion pending={pending} label="Сохраняем категорию">
      <form onSubmit={handleSubmit} noValidate>
        <fieldset disabled={pending} className={styles.fieldset}>
          <legend>Редактирование категории {category.name}</legend>
          <p>
            <label htmlFor={nameId}>Наименование категории</label>
            <input
              id={nameId}
              name="name"
              type="text"
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
            />
          </p>
          <CategoryIconPicker
            value={iconKey}
            onChange={setIconKey}
            disabled={pending}
          />
          {inputError && <SimpleError>{inputError}</SimpleError>}
          {errorMessage && <SimpleError>{errorMessage}</SimpleError>}
          <div className={styles.actions}>
            <button type="submit" disabled={pending}>
              Сохранить
            </button>
            <button type="button" disabled={pending} onClick={onClose}>
              Отмена
            </button>
          </div>
          {pending && <p role="status">Сохранение...</p>}
        </fieldset>
      </form>
    </PendingRegion>
  );
}
