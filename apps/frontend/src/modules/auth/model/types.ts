import { z } from "zod";

import { LoginRequestDTO } from "@/common/api/generate/model";

export type LoginData = z.input<typeof LoginRequestDTO>;
