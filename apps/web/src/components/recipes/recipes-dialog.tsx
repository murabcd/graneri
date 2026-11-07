import { Button } from "@workspace/ui/components/button";
import { Field, FieldGroup } from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import { Label } from "@workspace/ui/components/label";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import { Textarea } from "@workspace/ui/components/textarea";
import { useMutation, useQuery } from "convex/react";
import { Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { ManageDialogShell } from "@/components/ui/manage-dialog-shell";
import { useActiveWorkspaceId } from "@/hooks/active-workspace-context";
import { useSeededDraftCollection } from "@/hooks/use-seeded-form-state";
import {
	createUniqueDraftName,
	createUniqueDraftSlug,
} from "@/lib/draft-naming";
import { logError } from "@/lib/logger";
import { getRecipeIcon, type RecipePrompt } from "@/lib/recipes";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";

type RecipeDraft = RecipePrompt;

export type RecipesDialogProps = {
	open: boolean;
	onOpenChange: (open: boolean) => void;
};

type RecipePayload = Array<{
	slug: string;
	name: string;
	prompt: string;
}>;

const MAX_RECIPE_DRAFTS = 10;
const NEW_RECIPE_NAME = "New recipe";

const toRecipeDrafts = (recipes: RecipePayload): RecipeDraft[] =>
	recipes.map((recipe) => ({
		slug: recipe.slug,
		name: recipe.name,
		prompt: recipe.prompt,
	}));

const EMPTY_RECIPE_DRAFTS: RecipeDraft[] = [];

const useRecipeDraftEditor = ({
	activeWorkspaceId,
	identity,
	onOpenChange,
	recipeData,
	saveRecipes,
}: {
	activeWorkspaceId: Id<"workspaces"> | null;
	identity: string | null;
	onOpenChange: (open: boolean) => void;
	recipeData: RecipePayload | undefined;
	saveRecipes: ReturnType<typeof useMutation<typeof api.recipes.saveAll>>;
}) => {
	const [isSaving, setIsSaving] = useState(false);
	const baseline = useMemo(
		() => (recipeData ? toRecipeDrafts(recipeData) : EMPTY_RECIPE_DRAFTS),
		[recipeData],
	);
	const {
		activeDraft: selectedRecipe,
		activeSlug: activeRecipe,
		drafts: recipes,
		isDirty: hasChanges,
		resetDrafts,
		select: selectRecipe,
		updateActiveDraft: updateSelectedRecipe,
		updateDrafts: updateRecipes,
	} = useSeededDraftCollection({ identity, baseline });

	const updatePrompt = (value: string) => {
		updateSelectedRecipe((recipe) => ({
			...recipe,
			prompt: value,
		}));
	};

	const updateName = (value: string) => {
		updateSelectedRecipe((recipe) => ({
			...recipe,
			name: value,
		}));
	};

	const canCreateRecipe = recipes.length < MAX_RECIPE_DRAFTS;

	const createRecipe = () => {
		if (!canCreateRecipe) {
			return;
		}

		const name = createUniqueDraftName(
			NEW_RECIPE_NAME,
			recipes.map((recipe) => recipe.name),
		);
		const slug = createUniqueDraftSlug({
			baseName: name,
			existingSlugs: recipes.map((recipe) => recipe.slug),
			fallbackPrefix: "recipe",
		});

		updateRecipes((currentRecipes) => [
			...currentRecipes,
			{
				slug,
				name,
				prompt: "",
			},
		]);
		selectRecipe(slug);
	};

	const handleCancel = () => {
		if (hasChanges) {
			resetDrafts();
		}

		onOpenChange(false);
	};

	const handleSave = async () => {
		setIsSaving(true);

		try {
			if (!activeWorkspaceId) {
				return;
			}

			const savedRecipes = await saveRecipes({
				recipes: recipes.map((recipe) => ({
					slug: recipe.slug,
					name: recipe.name,
					prompt: recipe.prompt,
				})),
				workspaceId: activeWorkspaceId,
			});
			const nextRecipes = toRecipeDrafts(savedRecipes);
			updateRecipes(() => nextRecipes);
			selectRecipe(nextRecipes[0]?.slug ?? null);
			toast.success("Recipes saved");
			onOpenChange(false);
		} catch (error) {
			logError({
				event: "client.error",
				error: error,
				message: "Failed to save recipes",
			});
			toast.error("Failed to save recipes");
		} finally {
			setIsSaving(false);
		}
	};

	return {
		activeRecipe,
		canCreateRecipe,
		createRecipe,
		handleCancel,
		handleSave,
		hasChanges,
		isSaving,
		recipes,
		selectRecipe,
		selectedRecipe,
		updateName,
		updatePrompt,
	};
};

function RecipesEditor({
	hasChanges,
	isSaving,
	onCancel,
	onNameChange,
	onPromptChange,
	onSave,
	selectedRecipe,
}: {
	hasChanges: boolean;
	isSaving: boolean;
	onCancel: () => void;
	onNameChange: (value: string) => void;
	onPromptChange: (value: string) => void;
	onSave: () => void;
	selectedRecipe: RecipeDraft | null;
}) {
	return (
		<ScrollArea className="min-h-0 flex-1" viewportClassName="p-4 pt-0">
			{selectedRecipe ? (
				<div className="py-4">
					<FieldGroup className="gap-6">
						<Field>
							<Label
								htmlFor="recipe-name"
								className="text-xs text-muted-foreground"
							>
								Name
							</Label>
							<Input
								id="recipe-name"
								value={selectedRecipe.name}
								onChange={(event) => onNameChange(event.target.value)}
								className="border-border/70 bg-background/30"
							/>
						</Field>
						<Field>
							<Label
								htmlFor="recipe-prompt"
								className="text-xs text-muted-foreground"
							>
								Prompt
							</Label>
							<Textarea
								id="recipe-prompt"
								value={selectedRecipe.prompt}
								onChange={(event) => onPromptChange(event.target.value)}
								className="field-sizing-fixed h-[288px] overflow-y-auto resize-none border-border/70 bg-background/30 text-sm leading-6"
							/>
						</Field>
					</FieldGroup>
					<div className="flex justify-end gap-2 pt-6">
						<Button variant="ghost" onClick={onCancel} disabled={isSaving}>
							Cancel
						</Button>
						<Button onClick={onSave} disabled={!hasChanges || isSaving}>
							{isSaving ? "Saving..." : "Save"}
						</Button>
					</div>
				</div>
			) : (
				<div className="py-4" />
			)}
		</ScrollArea>
	);
}

export function RecipesDialog({ open, onOpenChange }: RecipesDialogProps) {
	const activeWorkspaceId = useActiveWorkspaceId();
	const recipeData = useQuery(
		api.recipes.list,
		activeWorkspaceId ? { workspaceId: activeWorkspaceId } : "skip",
	);
	const saveRecipes = useMutation(api.recipes.saveAll);
	const editor = useRecipeDraftEditor({
		activeWorkspaceId,
		// Drafts seed once per open dialog and workspace; live updates only flow
		// in while the drafts are pristine.
		identity: open && activeWorkspaceId ? String(activeWorkspaceId) : null,
		onOpenChange,
		recipeData,
		saveRecipes,
	});
	const { activeRecipe, recipes, selectRecipe } = editor;
	const navigationItems = useMemo(
		() =>
			recipes.map((recipe) => ({
				id: recipe.slug,
				icon: getRecipeIcon(recipe.slug),
				label: recipe.name,
			})),
		[recipes],
	);
	const createRecipeAction = {
		label: "New recipe",
		icon: Plus,
		onClick: editor.createRecipe,
		disabled: !editor.canCreateRecipe,
	};

	return (
		<ManageDialogShell
			activeItemId={activeRecipe}
			description="Browse and manage your recipe prompts."
			footerAction={createRecipeAction}
			items={navigationItems}
			navigationTitle="Recipes"
			onOpenChange={onOpenChange}
			onSelect={selectRecipe}
			open={open}
			title="Manage recipes"
		>
			<RecipesEditor
				hasChanges={editor.hasChanges}
				isSaving={editor.isSaving}
				onCancel={editor.handleCancel}
				onNameChange={editor.updateName}
				onPromptChange={editor.updatePrompt}
				onSave={editor.handleSave}
				selectedRecipe={editor.selectedRecipe}
			/>
		</ManageDialogShell>
	);
}
