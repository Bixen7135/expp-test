import { supabase } from './supabase';

interface TaskResult {
  taskId: string;
  score: number;
  difficulty: 'easy' | 'medium' | 'hard';
  completed: boolean;
  timeSpent: number;
}

export async function updateUserStatistics(taskResult: TaskResult) {
  try {
    const { data: currentStats } = await supabase
      .from('user_statistics')
      .select('*')
      .single();

    if (!currentStats) {
      // Create initial stats if they don't exist
      const initialStats = {
        solvedTasks: taskResult.completed ? 1 : 0,
        totalTasks: 1,
        successRate: taskResult.completed ? 1 : 0,
        averageScore: taskResult.score,
        submissionsCount: 1,
        recentActivity: 1,
        tasksByDifficulty: {
          easy: taskResult.difficulty === 'easy' ? 1 : 0,
          medium: taskResult.difficulty === 'medium' ? 1 : 0,
          hard: taskResult.difficulty === 'hard' ? 1 : 0
        }
      };

      await supabase
        .from('user_statistics')
        .insert([initialStats]);
      
      return;
    }

    // Calculate updated statistics
    const updatedStats = {
      solvedTasks: currentStats.solvedTasks + (taskResult.completed ? 1 : 0),
      totalTasks: currentStats.totalTasks + 1,
      successRate: ((currentStats.solvedTasks + (taskResult.completed ? 1 : 0)) / (currentStats.totalTasks + 1)),
      averageScore: ((currentStats.averageScore * currentStats.totalTasks + taskResult.score) / (currentStats.totalTasks + 1)),
      submissionsCount: currentStats.submissionsCount + 1,
      recentActivity: currentStats.recentActivity + 1,
      tasksByDifficulty: {
        ...currentStats.tasksByDifficulty,
        [taskResult.difficulty]: currentStats.tasksByDifficulty[taskResult.difficulty] + (taskResult.completed ? 1 : 0)
      }
    };

    // Update statistics in the database
    await supabase
      .from('user_statistics')
      .update(updatedStats)
      .eq('user_id', (await supabase.auth.getUser()).data.user?.id);

  } catch (error) {
    console.error('Error updating user statistics:', error);
    throw error;
  }
} 