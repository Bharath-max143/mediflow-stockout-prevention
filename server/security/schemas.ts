import { z } from 'zod';

const idPattern = /^[A-Z0-9_-]{3,40}$/i;

export const LoginSchema = z
  .object({
    username: z.string().trim().min(3).max(32),
    password: z.string().min(8).max(128),
  })
  .strict();

export const BootstrapAdminSchema = z
  .object({
    username: z.string().trim().min(3).max(32),
    password: z.string().min(8).max(128),
    displayName: z.string().trim().min(2).max(60),
    setupSecret: z.string().min(12).max(256),
  })
  .strict();

export const CreateOperatorSchema = z
  .object({
    username: z.string().trim().min(3).max(32),
    password: z.string().min(8).max(128),
    displayName: z.string().trim().min(2).max(60),
    role: z.enum(['admin', 'approver', 'analyst']),
  })
  .strict();

export const DemoSessionSchema = z
  .object({
    evaluatorName: z.string().trim().min(2).max(40).optional(),
  })
  .strict();

export const AdjustBatchSchema = z
  .object({
    quantity: z.number().finite().int().min(0).max(100_000),
  })
  .strict();

export const ModifyTransferSchema = z
  .object({
    quantity: z.number().finite().int().min(1).max(100_000),
  })
  .strict();

export const DelayPoSchema = z
  .object({
    delayDays: z.number().finite().int().min(1).max(30),
  })
  .strict();

export const RejectReasonSchema = z
  .object({
    reason: z.string().trim().max(400).optional(),
  })
  .strict();

export const RiskThresholdsSchema = z
  .object({
    criticalStockoutDays: z.number().finite().int().min(1).max(14),
    highStockoutDays: z.number().finite().int().min(2).max(30),
    mediumStockoutDays: z.number().finite().int().min(3).max(60),
    criticalMedMultiplier: z.number().finite().min(1).max(2.5).optional(),
  })
  .strict()
  .refine((d) => d.criticalStockoutDays < d.highStockoutDays && d.highStockoutDays < d.mediumStockoutDays, {
    message: 'Thresholds must strictly satisfy criticalStockoutDays < highStockoutDays < mediumStockoutDays.',
  });

export const CsvImportSchema = z
  .object({
    csv: z.string().trim().min(10).max(500_000),
  })
  .strict();

export const RunAgentsSchema = z
  .object({
    scopeFacilityId: z.string().trim().regex(idPattern).optional(),
    scopeMedicineId: z.string().trim().regex(idPattern).optional(),
    objective: z.string().trim().min(3).max(500).optional(),
    triggerType: z.string().trim().min(2).max(120).optional(),
  })
  .strict();

export const DigitalTwinSchema = z
  .object({
    demandMultiplierPct: z.number().finite().min(50).max(250).default(100),
    seasonalWavePct: z.number().finite().min(0).max(50).default(0),
    supplierDelayDays: z.number().finite().int().min(0).max(14).default(0),
    transportDisruptionFactor: z.number().finite().min(1).max(3).default(1),
    closedFacilityId: z.string().trim().regex(idPattern).nullable().default(null),
    shockMedicineId: z.string().trim().regex(idPattern).nullable().default(null),
    shockFacilityId: z.string().trim().regex(idPattern).nullable().default(null),
    shockInventoryDropPct: z.number().finite().int().min(0).max(85).default(0),
  })
  .strict();

export const AssistantChatSchema = z
  .object({
    question: z.string().trim().min(1).max(1500),
    history: z
      .array(
        z
          .object({
            role: z.enum(['user', 'assistant']),
            content: z.string().max(12000),
          })
          .strict()
      )
      .max(12)
      .default([]),
  })
  .strict();

// Structured execution plan schema produced by the Gemini Supervisor Agent
export const SupervisorExecutionPlanSchema = z.object({
  planRationale: z.string().min(10).max(600),
  selectedAgents: z
    .array(
      z.enum([
        'demand_forecasting',
        'expiry_intelligence',
        'redistribution',
        'procurement',
        'safety_validation',
        'decision_intelligence',
      ])
    )
    .min(1),
  priorityFacilityIds: z.array(z.string()).max(10).default([]),
  priorityMedicineIds: z.array(z.string()).max(30).default([]),
  runProcurementAfterRedistribution: z.boolean().default(true),
  skipReasons: z.array(z.string()).max(6).default([]),
});

export type ValidatedSupervisorPlan = z.infer<typeof SupervisorExecutionPlanSchema>;
