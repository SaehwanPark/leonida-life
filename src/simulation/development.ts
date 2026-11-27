import type {
  CharacterAttributes,
  EducationStage,
  HealthConditionKind
} from "../domain/character.js";
import { clampUnit } from "../domain/types.js";
import { sampleBernoulli, type Pcg32State } from "./prng.js";

const ADULTHOOD_MONTHS = 216;

export function deriveEducationStageForAge(
  currentStage: EducationStage,
  ageMonths: number
): EducationStage {
  if (currentStage === "left-early" || currentStage === "graduated") {
    return currentStage;
  }
  if (ageMonths >= ADULTHOOD_MONTHS) {
    return "graduated";
  }
  if (ageMonths >= 180) {
    return "high";
  }
  if (ageMonths >= 144) {
    return "middle";
  }
  if (ageMonths >= 72) {
    return "elementary";
  }
  if (ageMonths >= 36) {
    return "preschool";
  }
  return "none";
}

/**
 * Models monthly high-school retention risk during ages 16-17 under severe
 * household arrears or sustained illness strain while keeping age-chronological baseline.
 */
export function evaluateYouthHighSchoolRetention(
  currentStage: EducationStage,
  ageMonths: number,
  householdArrearsCents: number,
  healthCondition: HealthConditionKind,
  rngState: Pcg32State
): Readonly<{
  nextStage: EducationStage;
  reason: "household-hardship" | "health-strain" | null;
  nextRng: Pcg32State;
}> {
  const chronological = deriveEducationStageForAge(currentStage, ageMonths);
  if (chronological !== "high" || ageMonths < 192 || ageMonths >= ADULTHOOD_MONTHS) {
    return { nextStage: chronological, reason: null, nextRng: rngState };
  }

  let dropoutProb = 0;
  let triggerReason: "household-hardship" | "health-strain" = "household-hardship";
  if (householdArrearsCents >= 300000 && healthCondition !== "healthy") {
    dropoutProb = 0.02;
    triggerReason = "health-strain";
  } else if (householdArrearsCents >= 500000) {
    dropoutProb = 0.012;
    triggerReason = "household-hardship";
  } else if (healthCondition === "acute-illness") {
    dropoutProb = 0.008;
    triggerReason = "health-strain";
  }

  if (dropoutProb <= 0) {
    return { nextStage: chronological, reason: null, nextRng: rngState };
  }

  const roll = sampleBernoulli(rngState, dropoutProb);
  if (roll.value) {
    return { nextStage: "left-early", reason: triggerReason, nextRng: roll.next };
  }
  return { nextStage: chronological, reason: null, nextRng: roll.next };
}

export type ChildhoodActivityFocus =
  | "balanced"
  | "study"
  | "workshop"
  | "social"
  | "household-help";

/**
 * Diminishing-returns development update from CHARACTER.md:
 * a_{t+1} = clip_[0,1](a_t + eta * x_t * (1 - a_t) - delta * a_t + eps)
 */
export function applyDiminishingGrowth(
  current: number,
  intensity: number,
  learningEfficiency: number,
  decayRate: number = 0,
  stochasticShock: number = 0
): number {
  if (!Number.isFinite(current) || !Number.isFinite(intensity) || !Number.isFinite(learningEfficiency)) {
    throw new RangeError("Development parameters must be finite");
  }
  const boundedCurrent = clampUnit(current);
  const effectiveIntensity = Math.max(0, intensity);
  const gain = Math.max(0, learningEfficiency) * effectiveIntensity * (1 - boundedCurrent);
  const decay = Math.max(0, decayRate) * boundedCurrent;
  return clampUnit(boundedCurrent + gain - decay + stochasticShock);
}

export function applyMonthlyActivityDevelopment(
  attributes: CharacterAttributes,
  skills: Readonly<Record<string, number>>,
  focus: ChildhoodActivityFocus,
  ageMonths: number,
  healthCapacity: number = 1.0
): Readonly<{
  attributes: CharacterAttributes;
  skills: Readonly<Record<string, number>>;
}> {
  const healthFactor = 0.5 + 0.5 * clampUnit(healthCapacity);
  // Infants/toddlers under 36 months develop primarily through observation/care, not chosen focus
  if (ageMonths < 36) {
    return {
      attributes: {
        ...attributes,
        physical: applyDiminishingGrowth(attributes.physical, 0.25, 0.015 * healthFactor),
        problemSolving: applyDiminishingGrowth(attributes.problemSolving, 0.2, 0.012 * healthFactor),
        social: applyDiminishingGrowth(attributes.social, 0.2, 0.012 * healthFactor)
      },
      skills
    };
  }

  // Age-conditioned learning efficiency peaks in youth and stays non-zero in adulthood
  const eta = (ageMonths < 216 ? 0.018 : 0.01) * healthFactor;
  const nextSkills: Record<string, number> = { ...skills };

  switch (focus) {
    case "study": {
      const lit = nextSkills["literacy"] ?? 0;
      nextSkills["literacy"] = applyDiminishingGrowth(lit, 0.9, eta);
      return {
        attributes: {
          ...attributes,
          problemSolving: applyDiminishingGrowth(attributes.problemSolving, 0.85, eta),
          selfRegulation: applyDiminishingGrowth(attributes.selfRegulation, 0.4, eta)
        },
        skills: nextSkills
      };
    }
    case "workshop": {
      const mech = nextSkills["mechanics"] ?? 0;
      nextSkills["mechanics"] = applyDiminishingGrowth(mech, 0.9, eta);
      return {
        attributes: {
          ...attributes,
          practical: applyDiminishingGrowth(attributes.practical, 0.85, eta),
          physical: applyDiminishingGrowth(attributes.physical, 0.35, eta)
        },
        skills: nextSkills
      };
    }
    case "social": {
      const ret = nextSkills["retail"] ?? 0;
      nextSkills["retail"] = applyDiminishingGrowth(ret, 0.55, eta);
      return {
        attributes: {
          ...attributes,
          social: applyDiminishingGrowth(attributes.social, 0.85, eta),
          creativity: applyDiminishingGrowth(attributes.creativity, 0.45, eta)
        },
        skills: nextSkills
      };
    }
    case "household-help": {
      const care = nextSkills["caregiving"] ?? 0;
      nextSkills["caregiving"] = applyDiminishingGrowth(care, 0.7, eta);
      return {
        attributes: {
          ...attributes,
          selfRegulation: applyDiminishingGrowth(attributes.selfRegulation, 0.75, eta),
          practical: applyDiminishingGrowth(attributes.practical, 0.5, eta)
        },
        skills: nextSkills
      };
    }
    case "balanced": {
      return {
        attributes: {
          problemSolving: applyDiminishingGrowth(attributes.problemSolving, 0.25, eta),
          practical: applyDiminishingGrowth(attributes.practical, 0.25, eta),
          social: applyDiminishingGrowth(attributes.social, 0.25, eta),
          selfRegulation: applyDiminishingGrowth(attributes.selfRegulation, 0.25, eta),
          physical: applyDiminishingGrowth(attributes.physical, 0.25, eta),
          creativity: applyDiminishingGrowth(attributes.creativity, 0.25, eta)
        },
        skills: nextSkills
      };
    }
  }
}
