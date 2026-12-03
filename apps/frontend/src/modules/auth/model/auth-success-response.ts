import { SuccessResponseDTO } from "@/common/api/generate/model";

export const authSuccessResponseSchema = SuccessResponseDTO.refine(
  (response) => response.success,
);
